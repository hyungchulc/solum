import { useCallback, useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { Check, ExternalLink, Inbox, Paperclip } from 'lucide-react'
import { AGENT_CHECK_IN_MS, inboxSight, inboxStage, type InboxStage } from '../../../../packages/core/src/adapters/agentServices'
import type { InboxKind, InboxState, InboxTask, TunnelCheck } from '../api'
import { useApi } from '../workspace'
import { formatNumber, useI18n, type MessageKey } from '../i18n'
import { errorText } from '../i18n/said'
import { INBOX_SECRET, setupText, TEST_TASK, tunnelCommands } from '../../../../packages/core/src/adapters/agentInboxSetup'
import { TOKEN_DAYS, TOKEN_ENDS_SOON_MS } from '../../../../packages/core/src/adapters/agentIcons'
import { AgentIcon, AgentIconPicker } from './AgentIcon'
import { DirectiveWarning } from './DirectiveWarning'
import { formatBytes } from './StoragePanel'
import { CopyText, Disclosure, StatusPill, Toggle, errorMessage, stamp, useAction, type StatusTone } from './ui'

type Agent = InboxState['agents'][number]
type Door = InboxState['door']
/** Shows what solumd has answered. */
type Shown = (state:InboxState) => void

const LOOK_MS = 5_000
const SHOWN = 5, LONG = 600, MOST = 8_000, NOTE_MOST = 500
const TESTS = new Set<string>(Object.values(TEST_TASK))

/** The apps whose own ways in Solum knows. */
const APPS = {
  pickle: { name: 'Pickle', about: 'Pickle, the personal agent for calls, bookings and errands. A scheduled task there looks into the inbox.' },
  muse: { name: 'Meta Muse', about: 'Muse, the personal agent of Meta. A custom connector there reaches the inbox.' },
} as const satisfies Record<Exclude<InboxKind,'other'>,{name:string;about:MessageKey}>
/** `next` is another way for the same agent, when there is one. */
const ROUTES: Record<InboxKind,{first:MessageKey;next?:MessageKey}> = {
  pickle: { first:'A scheduled task that asks the inbox over HTTPS' },
  muse: { first:'A custom connector to the inbox over MCP', next:'A schedule that asks the inbox over HTTPS' },
  other: { first:'The inbox over HTTPS or MCP' },
}
const USED = { http:'The inbox over HTTPS', mcp:'The inbox over MCP' } as const satisfies Record<string,MessageKey>

/** Only what the agent has done with the token of now, and what the user can do to get one step further. */
const STAGES: Record<Exclude<InboxStage,'no-token'>,{known:MessageKey;next?:MessageKey}> = {
  token: { known:'Only the token is made. Nobody has come with it yet.', next:'Set {name} up with the text below. This changes when it comes for the first time.' },
  seen: { known:'It came in with its token, but has taken no task yet. So it is not known whether it can do one.', next:'Send the test task below.' },
  took: { known:'It took a task, last at {time}. No answer that says it is done has come back yet.', next:'Look at the task below. When no answer comes, look into the app of {name}.' },
  answered: { known:'It took a task and sent an answer, last at {time}. So the way there and back works.' },
}

const STATES: Record<InboxTask['state'],{label:MessageKey;tone:StatusTone}> = {
  waiting: { label:'Waits for the agent', tone:'neutral' }, claimed: { label:'Picked up', tone:'info' }, silent: { label:'No word from the agent', tone:'warning' }, done: { label:'Answered', tone:'success' },
  failed: { label:'Did not work', tone:'destructive' }, cancelled: { label:'Cancelled', tone:'neutral' },
}

/** Only what is known: a task that was picked up can be half done, whatever became of it. */
function outcome({state,reason,claims}:InboxTask):MessageKey|undefined {
  if (state==='waiting') return claims ? 'You gave it out again. Something may be done already from the time before.' : undefined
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

const FILE_KINDS: [string,MessageKey][] = [['image/','Picture'],['audio/','Sound recording'],['application/pdf','PDF file'],['application/zip','ZIP or Office file'],['text/','Text']]
/** Only their names. Nothing is shown of them or opened, and they become files only when the user saves one. */
function AnswerFiles({files,name,shown}:{files:NonNullable<InboxTask['answer']>['files'];name:string;shown:Shown}) {
  const api = useApi(), {t,locale} = useI18n(), {busy,error,run} = useAction()
  if (!files?.length) return null
  return <div className="space-y-2">
    <p className="muted">{t('Files from {name}. Nobody has checked them, and Solum does not open them. They are kept with this task until you save one or delete the task.',{name})}</p>
    <ul className="space-y-1">{files.map(file=>{ const kind = FILE_KINDS.find(([start])=>file.type.startsWith(start)); return <li key={file.id} className="flex items-center gap-2 flex-wrap"><Paperclip className="shrink-0"/><span className="min-w-0 break-all" dir="auto">{file.name}</span>
      <span className="muted">{[kind && t(kind[1]),formatBytes(locale,file.size)].filter(Boolean).join(', ')}</span>
      {file.savedAs ? <span className="muted ml-auto">{t('Saved in One DB')}</span>
        : <button className="btn ml-auto" disabled={!!busy} aria-label={t('Save into One DB: {file}',{file:file.name})} onClick={()=>void run('save',async()=>shown(await api.saveInboxFile(file.id)))}>{t('Save into One DB')}</button>}</li> })}</ul>
    {error && <p role="alert">{error}</p>}
  </div>
}

function Task({task,name,flag,shown}:{task:InboxTask;name:string;flag:boolean;shown:Shown}) {
  const api = useApi(), {t,locale} = useI18n(), {busy,error,run} = useAction()
  const [sure,setSure] = useState(false)
  const {state,answer,notes,noteCount,late} = task, over = state!=='waiting' && state!=='claimed' && state!=='silent', why = outcome(task)
  return <li className="py-3 space-y-2">
    <div className="flex items-center gap-2 flex-wrap"><StatusPill tone={STATES[state].tone}>{t(STATES[state].label)}</StatusPill><time className="muted" dateTime={task.createdAt}>{stamp(task.createdAt,locale)}</time>
      <button className="btn ml-auto" disabled={!!busy} aria-label={t(over?'Delete the task: {task}':'Cancel the task: {task}',{task:task.text.slice(0,60)})}
        onClick={()=>{ if (over) setSure(true); else void run('end',async()=>shown(await api.cancelInboxTask(task.id))) }}>{t(over?'Delete':'Cancel')}</button></div>
    {/* The task can end, and the button change, while the user is about to press Cancel. So the answer goes only after a second yes. */}
    {over && sure && <div role="group" aria-label={t('Delete for good')} className="space-y-2"><p>{t('This deletes the task for good, with everything that the agent wrote about it.')}</p>
      <div className="actions"><button className="btn" autoFocus disabled={!!busy} onClick={()=>setSure(false)}>{t('Cancel')}</button>
        <button className="btn danger" disabled={!!busy} onClick={()=>void run('end',async()=>shown(await api.deleteInboxTask(task.id)))}>{t('Delete for good')}</button></div></div>}
    <LongText text={task.text}/>
    {why && <p className={over&&!task.claims?'muted':'warning rounded-lg p-2'}>{t(why)}</p>}
    {state==='claimed' && <p className="muted">{t('{name} has it until {time}, and longer when it says how it goes.',{name,time:stamp(task.leaseUntil!,locale)})}</p>}
    {state==='silent' && <div className="warning rounded-lg p-2 space-y-2"><p>{t('{name} has it, and has said nothing since {time}. It can be slow or have stopped. Its answer still counts when it comes.',{name,time:stamp(task.silentSince!,locale)})}</p>
      <p>{t('Look first at what is done already. Give the task out again only when nobody works on it any more, or it is done twice.')}</p>
      <button className="btn" disabled={!!busy} aria-label={t('Give the task out again: {task}',{task:task.text.slice(0,60)})} onClick={()=>void run('again',async()=>shown(await api.giveInboxTaskAgain(task.id)))}>{t('Give it out again')}</button></div>}
    {!!notes.length && <Disclosure title={t('How it goes: {count}',{count:formatNumber(locale,noteCount)})} defaultOpen={state==='claimed'||state==='silent'}>
      {noteCount>notes.length && <p className="muted">{t('Only the newest ones are shown.')}</p>}
      <ul className="space-y-2">{notes.map((note,index)=><li key={note.at+index}><time className="muted" dateTime={note.at}>{stamp(note.at,locale)}</time><Written text={note.text} flag={flag}/></li>)}</ul></Disclosure>}
    {answer && <div className="border-t pt-2 space-y-1"><p className="muted">{t('Answer of {name}, {time}',{name,time:stamp(answer.at,locale)})}</p><Written text={answer.text} flag={flag}/><AnswerFiles files={answer.files} name={name} shown={shown}/></div>}
    {late.map((one,index)=><div key={one.at+index} className="warning rounded-lg p-2 space-y-1"><p>{t(state==='cancelled'?'This came after the task was cancelled, {time}:':'This came from an earlier try, {time}. The work can have been done twice:',{time:stamp(one.at,locale)})}</p>
      <div className="text-[color:var(--label-primary)]"><Written text={one.text} flag={flag}/><AnswerFiles files={one.files} name={name} shown={shown}/></div></div>)}
    {error && <p role="alert">{error}</p>}
  </li>
}

/** For the user, next to the field for a new task. */
function OwnNote({agent,shown}:{agent:Agent;shown:Shown}) {
  const api = useApi(), {t} = useI18n(), {busy,error,run} = useAction(), field = useId()
  const [text,setText] = useState<string>()
  if (text===undefined) return <div className="space-y-1">
    {agent.note && <><p className="muted">{t('Your note on what {name} may get:',{name:agent.name})}</p><LongText text={agent.note}/></>}
    <button className="btn" onClick={()=>setText(agent.note??'')}>{t(agent.note?'Change the note':'Note what it may get')}</button></div>
  return <form className="space-y-2" onSubmit={e=>{ e.preventDefault();void run('note',async()=>{ shown(await api.noteInboxAgent(agent.id,text));setText(undefined) }) }}>
    <label className="block" htmlFor={field}>{t('What {name} may get',{name:agent.name})}</label>
    <textarea id={field} className="field" autoFocus rows={2} maxLength={NOTE_MOST} value={text} disabled={!!busy} aria-describedby={field+'-note'} onChange={e=>setText(e.target.value)}/>
    <p className="muted" id={field+'-note'}>{t('Only a reminder for you. No agent gets this note, and Solum does not check a task against it.')}</p>
    <div className="actions"><button type="button" className="btn" disabled={!!busy} onClick={()=>setText(undefined)}>{t('Cancel')}</button><button className="btn primary" disabled={!!busy}>{t('Save')}</button></div>
    {error && <p role="alert">{error}</p>}
  </form>
}

function Tasks({agent,flag,shown}:{agent:Agent;flag:boolean;shown:Shown}) {
  const api = useApi(), {t,locale} = useI18n(), {busy,error,run} = useAction()
  const [text,setText] = useState(''), [most,setMost] = useState(SHOWN), [older,setOlder] = useState<{tasks:InboxTask[];next?:number}>()
  // The same for as long as the text is, so that a second try after a lost answer leaves one task.
  const key = useRef(''), testKey = useRef('')
  const field = useId(), active = agent.token==='active'
  const last = agent.tasks.at(-1)?.number ?? 0, all = [...agent.tasks,...(older?.tasks.filter(({number})=>number<last)??[])], next = older ? older.next : agent.next
  const leave = (name:'send'|'test',what:string,mine:typeof key,done?:()=>void) => {
    mine.current ||= crypto.randomUUID()
    void run(name,async()=>{ shown(await api.postInboxTask(agent.id,what,mine.current));mine.current='';done?.()
      // The first page has moved on by one, and older ones would no longer follow it.
      setOlder(undefined) })
  }
  const send = (event:FormEvent) => { event.preventDefault();leave('send',text,key,()=>setText('')) }
  // One at a time is enough to know.
  const testing = agent.tasks.some(({text,state})=>TESTS.has(text) && (state==='waiting'||state==='claimed'||state==='silent'))
  // The key is for a second try of the same words. When the first try did arrive after all, or the language is another one, the next press is a new task.
  useEffect(()=>{ testKey.current='' },[testing,locale])
  const more = () => {
    if (most<all.length) { setMost(most+10);return }
    void run('more',async()=>{ const page = await api.inboxTasks(agent.id,next!);setOlder(before=>({...page,tasks:[...before?.tasks??[],...page.tasks]}));setMost(most+10) })
  }
  return <div className="border-t pt-3 space-y-3">
    {active && <OwnNote agent={agent} shown={shown}/>}
    {active && <form className="space-y-2" onSubmit={send}>
      <label className="block" htmlFor={field}>{t('Task for {name}',{name:agent.name})}</label>
      <textarea id={field} className="field" rows={3} maxLength={MOST} value={text} disabled={busy==='send'} aria-describedby={field+'-note'} onChange={e=>{ setText(e.target.value);key.current='' }}/>
      <p className="muted" id={field+'-note'}>{t('The text leaves this computer when {name} picks it up, and then it stands in the list under Usage. Write in it only what {name} may know.',{name:agent.name})}</p>
      <p className="muted">{t('The test task says only: {task}',{task:TEST_TASK[locale]})}</p>
      <div className="actions"><button type="button" className="btn" disabled={!!busy||testing} onClick={()=>leave('test',TEST_TASK[locale],testKey)}>{t('Send the test task')}</button>
        <button className="btn primary" disabled={!!busy||!text.trim()}>{t(busy==='send'?'Leaving it in the inbox…':'Leave it in the inbox')}</button></div>
    </form>}
    {error && <p role="alert">{error}</p>}
    {all.length ? <ul className="divide-y" aria-label={t('Tasks of {name}',{name:agent.name})}>{all.slice(0,most).map(task=><Task key={task.id} task={task} name={agent.name} flag={flag}
      shown={state=>{ shown(state);setOlder(now=>now && {...now,tasks:now.tasks.filter(({id})=>id!==task.id)}) }}/>)}</ul> : <p className="muted">{t('No tasks yet.')}</p>}
    {(most<all.length||next!==undefined) && <button className="btn" disabled={!!busy} onClick={more}>{t('Show more')}</button>}
  </div>
}

const ENDS: Record<typeof TOKEN_DAYS[number],MessageKey> = { 0:'No end', 30:'30 days', 90:'90 days', 365:'1 year' }
function TokenEnd({days,choose,busy}:{days:number;choose:(days:number)=>void;busy:boolean}) {
  const {t} = useI18n()
  return <label className="block space-y-1"><span>{t('How long the token is good')}</span><select className="field" value={days} disabled={busy} onChange={e=>choose(Number(e.target.value))}>{TOKEN_DAYS.map(one=><option key={one} value={one}>{t(ENDS[one])}</option>)}</select></label>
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

function AgentCard({agent,door,token,flag,shown,made,forget}:{agent:Agent;door:Door;token?:string;flag:boolean;shown:Shown;made:(answer:InboxState&{id:string;token:string})=>void;forget:()=>void}) {
  const api = useApi(), {t,locale} = useI18n(), {busy,error,run} = useAction()
  const [asking,setAsking] = useState<'renew'|'revoke'|'remove'>(), [days,setDays] = useState(agent.tokenDays??0), [drawing,setDrawing] = useState(false)
  const {name,kind} = agent, {next} = ROUTES[kind], active = agent.token==='active'
  const now=Date.now(), observed=Date.parse(agent.lastSeenAt??''), tokenAt=Date.parse(agent.tokenMadeAt)
  const lastSeenAt=Number.isFinite(observed)&&observed>=tokenAt&&observed<=now?agent.lastSeenAt:undefined
  const lastRoute=lastSeenAt?agent.lastRoute:undefined
  const {status}=inboxSight(kind,[agent],door.open&&!door.agentsOff,now)
  const {stage,quiet}=inboxStage(agent,now), known=stage==='no-token'?undefined:STAGES[stage], proven=stage==='answered'?agent.lastDoneAt:agent.lastClaimAt
  const pill:{label:MessageKey;tone:StatusTone} = !active ? {label:'No good token',tone:'warning'} : status==='inbox-closed' ? {label:'Cannot come in now',tone:'neutral'} : status==='seen-before' ? {label:'No check-in lately',tone:'warning'} : status==='seen-recently' ? {label:'Checks in',tone:'success'} : {label:'No check-in yet',tone:'neutral'}
  const change = {
    renew: { ask:'The token of now stops working at once. {name} gets nothing until you have put the new one there. Open tasks stay.', yes:'Make a new token', go:async()=>made(await api.renewInboxToken(agent.id,days)) },
    revoke: { ask:'{name} gets nothing more from its next request on. Its open tasks are cancelled. What it has begun already, it can still finish on its own.', yes:'Revoke', go:async()=>{ forget();shown(await api.revokeInboxToken(agent.id)) } },
    remove: { ask:'Solum forgets {name}, its tasks and all answers. The token stops working at once. The scheduled task or connector in the other app stays there until you delete it.', yes:'Remove', go:async()=>{ forget();shown(await api.removeInboxAgent(agent.id)) } },
  } as const
  const wanted = asking && change[asking], endsSoon = active && !!agent.tokenEndsAt && Date.parse(agent.tokenEndsAt)-now<=TOKEN_ENDS_SOON_MS
  // For as long as the one before, so that one press is enough.
  const again = () => void run('change',async()=>made(await api.renewInboxToken(agent.id)))
  return <article className="card space-y-3" aria-label={name}>
    <div className="flex items-center gap-2 flex-wrap"><button className="icon text-accent" aria-expanded={drawing} aria-label={t('Change the icon of {name}',{name})} title={t('Change the icon of {name}',{name})} onClick={()=>setDrawing(!drawing)}><AgentIcon icon={agent.icon}/></button><h3>{name}</h3><span className="ml-auto"><StatusPill tone={pill.tone}>{t(pill.label)}</StatusPill></span></div>
    {drawing && <AgentIconPicker icon={agent.icon} busy={!!busy} choose={icon=>void run('icon',async()=>shown(await api.iconOfInboxAgent(agent.id,icon)))}/>}
    <dl className="space-y-1">
      <div><dt className="inline muted">{t('Way in:')} </dt><dd className="inline">{t(lastRoute ? USED[lastRoute] : ROUTES[kind].first)}{!lastRoute && ' '+t('(not used yet)')}</dd></div>
      {next && lastRoute!=='http' && <div><dt className="inline muted">{t('If that does not work:')} </dt><dd className="inline">{t(next)}</dd></div>}
      <div><dt className="inline muted">{t('Last check-in:')} </dt><dd className="inline">{lastSeenAt ? stamp(lastSeenAt,locale) : t('Never')}</dd></div>
      {active && agent.tokenEndsAt && <div><dt className="inline muted">{t('Token good until:')} </dt><dd className="inline">{stamp(agent.tokenEndsAt,locale)}</dd></div>}
      {known && <div><dt className="inline muted">{t('Known so far:')} </dt><dd className="inline">{t(known.known,{time:proven?stamp(proven,locale):''})}</dd></div>}
    </dl>
    {/* While nobody can come in, that is what to do first, and it is said below. */}
    {known && door.open && !door.agentsOff && (quiet
      ? <p>{t('It has not come for more than {count} minutes. See whether its schedule still runs in its own app, and whether the address above reaches this computer.',{count:formatNumber(locale,AGENT_CHECK_IN_MS/60_000)})}</p>
      : known.next && <p>{t(known.next,{name})}</p>)}
    {(endsSoon || agent.token==='expired') && <div className="warning rounded-lg p-2 space-y-2"><p>{t(endsSoon?'The token of {name} ends {time}. After that it gets nothing until you have put a new one there.':'The token of {name} ended {time}, so it gets nothing. Open tasks stay.',{name,time:stamp(agent.tokenEndsAt!,locale)})}</p>
      {agent.token==='expired' && <button className="btn" disabled={!!busy} onClick={again}>{t('Make a new token')}</button>}</div>}
    {agent.token==='revoked' && <p className="muted">{t('Its token was revoked, so {name} gets nothing. A new token lets it in again. Tasks that were cancelled stay cancelled.',{name})}</p>}
    {agent.token==='restored' && <p className="warning rounded-lg p-2">{t('A backup was restored, so the token from before is no longer good. Make a new one.')}</p>}
    {active && !door.open && <p className="warning rounded-lg p-2">{t('The inbox is closed, so {name} cannot come in. Open it above.',{name})}</p>}
    {active && token && <NewToken agent={agent} token={token} forget={forget}/>}
    {active && <Disclosure title={t('Set up {name}',{name})} defaultOpen={!lastSeenAt}>
      {door.url ? <div className="space-y-2">
        <p>{t(kind==='muse'?'Copy this text into the chat with {name}. When it opens its secure prompt, put the token there.':kind==='pickle'?'Copy this text into the chat with {name}. When it shows its secret card, put the token there.':'Copy this text to {name}. Put the token only where it keeps secrets.',{name})}</p>
        <CopyText text={setupText(kind,locale,door.url)}/>
        <p className="muted">{t('The token is not in the text, only the name {secret}.',{secret:INBOX_SECRET})}</p>
        <p className="muted">{t(kind==='other'?'Nobody has tried this with a real agent yet.':'Nobody has tried this text with a real {name} account yet. It follows what others have written about it, so the app can answer differently.',{name})}</p>
      </div> : <p>{t('First give the public address of the inbox above. The text for {name} needs it.',{name})}</p>}
    </Disclosure>}
    {agent.hello && <div className="space-y-1"><p className="muted">{t('What {name} says about itself, {time}. Nobody has checked it, and it allows nothing:',{name,time:stamp(agent.hello.at,locale)})}</p>
      <Written text={[agent.hello.about,...agent.hello.can.map(one=>'- '+one)].join('\n')} flag={flag}/></div>}
    {active && <Disclosure title={t('What {name} can reach',{name})}><div className="space-y-2">
      {door.url && <p className="break-all">{t('It comes to {address}. Solum never calls it.',{address:door.url})}</p>}
      <p>{t('Its token gives it only the tasks that you leave here for it. It can also see the shortened names of the accounts you have connected, and ask for them and for your Memory Forest. It gets nothing from there before you say yes.')}</p>
      <p>{t('Not possible: to give it files, or to stop it when it has begun a task.')}</p></div></Disclosure>}
    <Tasks agent={agent} flag={flag} shown={shown}/>
    {wanted ? <div role="group" aria-label={t(wanted.yes)} className="border-t pt-3 space-y-2"><p>{t(wanted.ask,{name})}</p>
      {asking==='renew' && <TokenEnd days={days} choose={setDays} busy={!!busy}/>}
      <div className="actions"><button className="btn" autoFocus disabled={!!busy} onClick={()=>setAsking(undefined)}>{t('Cancel')}</button>
        <button className={asking==='renew'?'btn':'btn danger'} disabled={!!busy} onClick={()=>void run('change',async()=>{ await wanted.go();setAsking(undefined) })}>{t(wanted.yes)}</button></div></div>
      : <div className="actions border-t pt-3">
        <button className="btn" disabled={!!busy} onClick={()=>{ if (active) { setDays(agent.tokenDays??0);setAsking('renew') } else again() }}>{t('New token')}</button>
        {active && <button className="btn" disabled={!!busy} onClick={()=>setAsking('revoke')}>{t('Revoke')}</button>}
        <button className="btn" disabled={!!busy} aria-label={t('Remove {item}',{item:name})} onClick={()=>setAsking('remove')}>{t('Remove')}</button></div>}
    {error && <p role="alert">{error}</p>}
  </article>
}

const PROGRAMS = { tailscale:'Tailscale', cloudflared:'cloudflared' } as const
const FOUND: Record<TunnelCheck['state'],MessageKey> = {
  missing: '{program}: not found on this computer.', signed_out: '{program}: installed, but not signed in.', stopped: '{program}: signed in, but switched off.', ready: '{program}: installed and signed in.',
  unclear: '{program}: installed, but it gave no clear answer. It may not be running, or there is no network.',
}

/** For those who do it by themselves. Solum knows nothing of such a tunnel and does not close it. */
function OtherWay({door,shown}:{door:Door;shown:Shown}) {
  const api = useApi(), {t} = useI18n(), {busy,error,run} = useAction()
  const [found,setFound] = useState<TunnelCheck[]>(), [address,setAddress] = useState(door.url)
  const {tailscale,cloudflared} = tunnelCommands(door.port,door.url)
  useEffect(()=>setAddress(door.url),[door.url])
  const take = (url:string) => void run('take',async()=>shown(await api.changeInbox({url})))
  return <Disclosure title={t('Another way to get an address')}>
    <div className="space-y-3">
      <p>{t('Run one of these in a terminal, with an account of your own. It has to go to port {port}, never to the port of the app. Solum does not close it for you.',{port:door.port})}</p>
      <button className="btn" disabled={!!busy} onClick={()=>void run('look',async()=>setFound((await api.inboxTunnels()).tunnels))}>{t(busy==='look'?'Looking…':'Look for Tailscale and cloudflared')}</button>
      <p className="muted">{t('This starts the two programs once to ask whether they are signed in, and changes nothing. cloudflared asks Cloudflare for that.')}</p>
      {found && <ul role="status" className="space-y-1">{found.map(({program,state,address})=><li key={program} className="flex items-center gap-2 flex-wrap">{t(FOUND[state],{program:PROGRAMS[program]})}
        {address && address!==door.url && <button className="btn" onClick={()=>take(address)}>{t('Take {address}',{address:address.replace('https://','')})}</button>}</li>)}</ul>}
      <h4>Tailscale Funnel</h4>
      <p className="muted">{t('Gives this computer a public address that ends in ts.net. Tailscale says that it cannot read what goes through. Funnel is a beta.')} {t(MAC_NOTE)}</p>
      <CopyText text={tailscale.on}/>
      <p className="muted">{t('To close it again:')}</p>
      <CopyText text={tailscale.off}/>
      <h4>Cloudflare Tunnel</h4>
      <p className="muted">{t('Needs a domain of your own at Cloudflare. Cloudflare can read what goes through. Do not use a quick tunnel, because its address changes each time.')}</p>
      <CopyText text={cloudflared}/>
      <p className="muted">{t('The last command has to go on running. Stop it to close the tunnel.')}</p>
      <form className="space-y-1" onSubmit={e=>{ e.preventDefault();take(address.trim()) }}>
        <label className="block space-y-1"><span>{t('Public address that your tunnel shows')}</span>
          <span className="flex gap-2"><input className="field" type="url" spellCheck={false} placeholder="https://my-mac.tail1234.ts.net" value={address} disabled={!!busy} onChange={e=>setAddress(e.target.value)}/>
            <button className="btn" disabled={!!busy||address.trim()===door.url}>{t('Save')}</button></span></label>
      </form>
      {error && <p role="alert">{error}</p>}
    </div>
  </Disclosure>
}

const MAC_NOTE = 'On a Mac it depends on which Tailscale is installed. The open source one (brew install tailscale) can do it, as Tailscale describes it.' satisfies MessageKey
const ASKS = 'For this, Solum asks two public name servers (1.1.1.1 of Cloudflare and 8.8.8.8 of Google) for the name, goes to the address as an agent would, and sees whether its own request comes in.' satisfies MessageKey
const LASTS = 'It is there only while Solum runs and the inbox is open. When Solum starts again, it opens this address again by itself, until you switch it off or close the inbox.' satisfies MessageKey
const NOT_READY = {
  missing: 'Tailscale is not on this computer. Install it from tailscale.com, sign in there, and look again.',
  signed_out: 'Tailscale is installed, but not signed in. Open it, sign in, and look again.',
  stopped: 'Tailscale is signed in, but switched off. Switch it on and look again.',
} as const satisfies Record<string,MessageKey>
const REACHES: Record<NonNullable<Door['check']>['result'],{text:MessageKey;good?:true}> = {
  reaches: { text:'Yes. The request came in here, so an agent in the cloud can reach the inbox too.', good:true },
  other: { text:'Something answers at this address, but not this inbox. Look where the tunnel leads.' },
  not_public: { text:'Not public yet: the public name servers do not know the name, or only with an address inside your own network. After opening, that can take up to 10 minutes. Try again then.' },
  no_answer: { text:'No answer from this address. The tunnel may be closed, or it is not ready yet.' },
  certificate: { text:'No secure connection: the certificate is missing, or it is not good for this name. A new address can need a minute for that.' },
  no_dns: { text:'The public name servers could not be asked. Is this computer online?' },
}

/** One address, one button. What is there already is told apart by who opened it. */
function Address({state,shown}:{state:InboxState;shown:Shown}) {
  const api = useApi(), {t,locale} = useI18n(), {busy,error,run} = useAction()
  const [asking,setAsking] = useState(false)
  const {door,tailscale:seen} = state, {url,funnel,check} = door
  // A yes is for what was shown when it was asked.
  const wanted = seen?.address
  const test = async() => shown(await api.checkInbox())
  const look = () => run('look',async()=>{ const next = await api.lookAtFunnel();shown(next);setAsking(next.tailscale?.state==='ready') })
  const publish = (address:string) => run('open',async()=>{ const next = await api.openFunnel(address);shown(next);setAsking(next.tailscale?.state==='ready') })
  const off = () => run('off',async()=>{ setAsking(false);shown(await api.closeFunnel()) })
  const problem = seen?.problem && <p role="alert">{errorText(seen.problem.error,seen.problem.text,locale)}</p>
  const byHand = seen?.command && <><p>{t('You can switch it off yourself in a terminal:')}</p><CopyText text={seen.command}/></>
  const kept = door.held!==undefined && <div className="warning rounded-lg p-3 space-y-2">
    {problem || <p>{t('Something public may still lead to port {port}, where the inbox was before. So it keeps this port and lets nobody in there.',{port:door.held})}</p>}{byHand}
    <button className="btn" disabled={!!busy} onClick={()=>void look()}>{t(busy==='look'?'Looking…':'Look again')}</button>
    {error && <p role="alert">{error}</p>}
  </div>
  if (!door.open) return kept || null
  return <div className="space-y-3">
    {kept}
    {url ? <>
      <p className="break-all"><strong>{url}</strong></p>
      {funnel?.address===url ? <p className="muted">{t(LASTS)}</p>
        : <p className="muted">{t('Solum has not opened this address, so it does not close it either.')}</p>}
      <div className="actions !justify-start"><button className="btn" disabled={!!busy} onClick={()=>void run('check',test)}>{t(busy==='check'||busy==='open'?'Trying it…':'Does it reach this computer?')}</button>
        {funnel && <button className="btn" disabled={!!busy} onClick={()=>void off()}>{t(busy==='off'?'Switching off…':'Switch the address off')}</button>}</div>
      <div role="status">{check && <p className={REACHES[check.result].good?'':'warning rounded-lg p-2'}>{t(REACHES[check.result].text)} <time className="muted" dateTime={check.at}>{stamp(check.at,locale)}</time></p>}</div>
      <p className="muted">{t(ASKS)}</p>
    </> : <>
      <p>{t('Agents in the cloud come over the internet, so the inbox needs a public address. Tailscale can give it one. You need an account there.')}</p>
      {asking && seen?.state==='ready' && wanted ? <div role="group" aria-label={t('Make the inbox public?')} className="warning rounded-lg p-3 space-y-2">
        {problem}
        <p>{t('This computer then has the public address {address}. Everybody on the internet can find it.',{address:wanted})}</p>
        <p>{t('Only the inbox can be reached there, and only with the token of an agent. An agent gets pages of your memory, or a connection such as your mail, only when you have allowed that agent in Security. Your notes, chats and the app cannot be reached.')}</p>
        <p>{t(LASTS)}</p>
        <p>{t('Solum does not try the address by itself. Press the button to try it.')}</p>
        <div className="actions"><button className="btn" autoFocus disabled={!!busy} onClick={()=>setAsking(false)}>{t('Cancel')}</button>
          <button className="btn primary" disabled={!!busy} onClick={()=>void publish(wanted)}>{t(busy==='open'?'Opening…':'Make it public')}</button></div>
      </div> : seen?.state==='needs_approval' && wanted && seen.link ? <div className="space-y-2">
        <p>{t('Tailscale wants your approval once, on its own page. Allow Funnel there, then come back and go on.')}</p>
        <p><a className="inline-flex items-center gap-1 text-accent hover:underline break-all" href={seen.link} target="_blank" rel="noreferrer">{seen.link}<ExternalLink/></a></p>
        <button className="btn primary" disabled={!!busy} onClick={()=>void publish(wanted)}>{t(busy?'Opening…':'I have allowed it, go on')}</button>
      </div> : seen?.state==='by_hand' ? <div className="space-y-2">
        <p>{t('{address} leads to the inbox already. Somebody opened it outside Solum, so Solum does not close it.',{address:wanted!})}</p>
        {byHand}
        <div className="actions !justify-start"><button className="btn" disabled={!!busy} onClick={()=>void look()}>{t(busy==='look'?'Looking…':'Look again')}</button></div>
      </div> : seen?.state==='open' ? <div className="space-y-2">
        <p>{t('{address} leads to the inbox already. Somebody opened it outside Solum, so Solum does not close it.',{address:wanted!})}</p>
        <div className="actions !justify-start"><button className="btn primary" disabled={!!busy} onClick={()=>void run('take',async()=>{ shown(await api.changeInbox({url:wanted!}));await test() })}>{t('Use this address')}</button></div>
        <p className="muted">{t(ASKS)}</p>
        {byHand}
      </div> : <div className="space-y-2">
        {seen && seen.state in NOT_READY && <><p className="warning rounded-lg p-2">{t(NOT_READY[seen.state as keyof typeof NOT_READY])}</p>{seen.state==='missing' && <p className="muted">{t(MAC_NOTE)}</p>}</>}
        {seen?.state==='failed' && <>{problem}{byHand}</>}
        <button className="btn primary" disabled={!!busy} onClick={()=>void look()}>{t(busy==='look'?'Looking…':seen && seen.state!=='ready'?'Look again':'Get an address with Tailscale')}</button>
        {!seen && <p className="muted">{t('This first looks whether Tailscale is there and signed in. Nothing is opened before you say yes.')}</p>}
      </div>}
    </>}
    {url && funnel && seen?.state!=='open' && !kept && <div className="warning rounded-lg p-3 space-y-2">
      <p>{t('The address is closed now.')} {seen && seen.state in NOT_READY && t(NOT_READY[seen.state as keyof typeof NOT_READY])}</p>{problem}
      {seen?.link && <p><a className="inline-flex items-center gap-1 text-accent hover:underline break-all" href={seen.link} target="_blank" rel="noreferrer">{seen.link}<ExternalLink/></a></p>}
      <button className="btn" disabled={!!busy} onClick={()=>void publish(url)}>{t(busy==='open'?'Opening…':'Open it again')}</button>
    </div>}
    {error && <p role="alert">{error}</p>}
    <OtherWay door={door} shown={shown}/>
  </div>
}

function Step({number,title,done,children}:{number:number;title:string;done:boolean;children:ReactNode}) {
  const {t} = useI18n()
  return <li className="border-t pt-3 space-y-3">
    <h4 className="flex items-center gap-2"><span aria-hidden="true" className={'inline-flex size-5 shrink-0 items-center justify-center rounded-full border text-xs '+(done?'text-accent':'muted')}>{done?<Check className="size-3"/>:number}</span>{title}{done && <span className="sr-only">{t('Done')}</span>}</h4>
    {children}
  </li>
}

function DoorCard({state,shown}:{state:InboxState;shown:Shown}) {
  const api = useApi(), {t,locale} = useI18n(), {busy,error,run} = useAction()
  const {door,agents} = state
  const [asking,setAsking] = useState(false), [port,setPort] = useState(String(door.port))
  const change = (what:Parameters<typeof api.changeInbox>[0]) => run('door',async()=>shown(await api.changeInbox(what)))
  const portNumber = Number(port), ready = door.open && !!door.url
  const last = agents.filter(({lastSeenAt})=>lastSeenAt).sort((a,b)=>b.lastSeenAt!.localeCompare(a.lastSeenAt!))[0]
  return <article className="card space-y-3" aria-label={t('Inbox for agents in the cloud')}>
    <div className="flex items-center gap-2 flex-wrap"><Inbox className="text-accent"/><h3>{t('Inbox for agents in the cloud')}</h3>
      <span className="ml-auto"><StatusPill tone={door.open?'success':door.enabled?'destructive':'neutral'}>{t(door.open?'The inbox is open':door.enabled?'Could not be opened':'The inbox is closed')}</StatusPill></span></div>
    <p>{t('Pickle and Muse run in the cloud and cannot reach this computer. You leave a task for them here. They look into this inbox by themselves, take the task and leave their answer.')}</p>
    {door.agentsOff && <p className="warning rounded-lg p-2">{t('The MCP server is off in Settings, under Connections. That shuts out every agent, also here.')}</p>}
    <ol className="space-y-3">
      <Step number={1} title={t('Open the inbox')} done={door.open}>
        <div className="flex items-center gap-3"><p className="muted flex-1 min-w-0">{door.enabled ? <>{t('Port {port} on this computer.',{port:door.port})}{door.refused>0 && ' '+t('Requests without a good token since Solum started: {count}. Programs that try out addresses find every public one, so some are normal.',{count:formatNumber(locale,door.refused)})}</> : t('It is closed until you open it.')}</p>
          <Toggle label={t('Open the inbox for agents')} checked={door.enabled} disabled={!!busy} onChange={on=>{ if (on) setAsking(true); else { setAsking(false);void change({enabled:false}) } }}/></div>
        {door.problem && <p role="alert">{errorText(door.problem.error,door.problem.text,locale)}</p>}
        {asking && !door.enabled && <form role="group" aria-label={t('Open the inbox?')} className="warning rounded-lg p-3 space-y-2" onSubmit={e=>{ e.preventDefault();void change({enabled:true,port:portNumber,url:door.url}).then(done=>{ if (done) setAsking(false) }) }}>
          <p>{t('Solum then takes requests on a second port of this computer. Only this inbox is there. An agent gets pages of your memory, or a connection such as your mail, only when you have allowed that agent in Security. Your notes, chats and the app are not there.')}</p>
          <p>{t('Whoever has the token of an agent can take the tasks that you leave for that agent, and answer them. Without a token there is nothing to see.')}</p>
          <p>{t('It is on the internet only once it has a public address. That is the next step.')}</p>
          <p>{t('It opens again by itself when Solum starts, until you close it.')}</p>
          <label className="block space-y-1"><span>{t('Port on this computer')}</span><input className="field" autoFocus inputMode="numeric" required pattern="[0-9]{4,5}" value={port} disabled={!!busy} onChange={e=>setPort(e.target.value)}/></label>
          <div className="actions"><button type="button" className="btn" disabled={!!busy} onClick={()=>setAsking(false)}>{t('Cancel')}</button><button className="btn primary" disabled={!!busy||!/^\d{4,5}$/.test(port)}>{t('Open the inbox')}</button></div>
        </form>}
        {error && <p role="alert">{error}</p>}
      </Step>
      <Step number={2} title={t('Give it an address')} done={ready && door.check?.result==='reaches'}>
        <Address state={state} shown={shown}/>
      </Step>
      <Step number={3} title={t('Connect Pickle or Muse')} done={!!last}>
        <p className="muted">{last ? t('{name} came last at {time}.',{name:last.name,time:stamp(last.lastSeenAt!,locale)})
          : !ready ? t('After the first two steps, connect the agent in its card below.')
          : agents.length ? t('Now copy the text in the card below into the chat with the agent, and give it the token when it asks for a secret.') : t('Now press Connect in the card of Pickle or Muse below. You get a text for its chat and a token.')}</p>
      </Step>
    </ol>
  </article>
}

function Connect({kind,shown}:{kind:'pickle'|'muse';shown:(answer:InboxState&{id:string;token:string})=>void}) {
  const api = useApi(), {t} = useI18n(), {busy,error,run} = useAction(), {name,about} = APPS[kind], [days,setDays] = useState(0)
  return <article className="card space-y-3" aria-label={name}>
    <div className="flex items-center gap-2 flex-wrap"><span className="text-accent"><AgentIcon/></span><h3>{name}</h3><span className="ml-auto"><StatusPill>{t('Disconnected')}</StatusPill></span></div>
    <p>{t(about)}</p>
    <p className="muted">{t('Way in:')} {t(ROUTES[kind].first)}</p>
    <TokenEnd days={days} choose={setDays} busy={!!busy}/>
    <div><button className="btn" disabled={!!busy} aria-label={t('Connect {name}',{name})} onClick={()=>void run('add',async()=>shown(await api.addInboxAgent(kind,name,{days})))}>{t('Connect')}</button></div>
    {error && <p role="alert">{error}</p>}
  </article>
}

function AddAgent({shown}:{shown:(answer:InboxState&{id:string;token:string})=>void}) {
  const api = useApi(), {t} = useI18n(), {busy,error,run} = useAction()
  const [open,setOpen] = useState(false), [kind,setKind] = useState<InboxKind>('other'), [name,setName] = useState(''), [days,setDays] = useState(0), [icon,setIcon] = useState('')
  if (!open) return <div><button className="btn" onClick={()=>{setKind('other');setName('');setDays(0);setIcon('');setOpen(true)}}>{t('Connect another agent')}</button></div>
  return <form className="card space-y-3" aria-label={t('Connect another agent')} onSubmit={e=>{ e.preventDefault();void run('add',async()=>{ shown(await api.addInboxAgent(kind,name.trim(),{days,...(icon && {icon})}));setOpen(false);setName('') }) }}>
    <h3>{t('Connect another agent')}</h3>
    <p className="muted">{t('For a second Pickle or Muse, or your own agent that can use HTTPS or MCP. Creating a token registers the agent, but does not make a connection or send any task.')}</p>
    <label className="block space-y-1"><span>{t('App')}</span><select className="field" value={kind} disabled={!!busy} onChange={e=>setKind(e.target.value as InboxKind)}>
      <option value="other">{t('Another one')}</option><option value="pickle">{APPS.pickle.name}</option><option value="muse">{APPS.muse.name}</option></select></label>
    <label className="block space-y-1"><span>{t('Name')}</span><input className="field" autoFocus required maxLength={60} value={name} disabled={!!busy} onChange={e=>setName(e.target.value)}/></label>
    <TokenEnd days={days} choose={setDays} busy={!!busy}/>
    <Disclosure title={t('Icon of the agent')}><AgentIconPicker icon={icon} choose={setIcon} busy={!!busy}/></Disclosure>
    <div className="actions"><button type="button" className="btn" disabled={!!busy} onClick={()=>setOpen(false)}>{t('Cancel')}</button><button className="btn primary" disabled={!!busy||!name.trim()}>{t('Create agent token')}</button></div>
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
  const shown = useCallback((next:InboxState) => { turn.current++;setState({door:next.door,tailscale:next.tailscale,agents:next.agents});setError('') },[])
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
  const made = (next:InboxState&{id:string;token:string}) => { setTokens(now=>({...now,[next.id]:next.token}));shown(next) }
  const forget = (agent:string) => setTokens(({[agent]:_,...rest})=>rest)
  if (!state) return error ? <p role="alert">{error}</p> : null
  const {door,agents} = state
  return <div className="space-y-3">
    {error && <p role="alert">{error}</p>}
    <DoorCard state={state} shown={shown}/>
    <div className="grid md:grid-cols-2 gap-4 items-start">
      {agents.map(agent=><AgentCard key={agent.id} agent={agent} door={door} token={tokens[agent.id]} flag={flag} shown={shown} made={made} forget={()=>forget(agent.id)}/>)}
      {(['pickle','muse'] as const).filter(kind=>!agents.some(agent=>agent.kind===kind)).map(kind=><Connect key={kind} kind={kind} shown={made}/>)}
      <AddAgent shown={made}/>
    </div>
    <p className="muted">{t('What an agent writes is only shown to you. It starts nothing in Solum, and it goes into no memory and to no model by itself.')}</p>
  </div>
}
