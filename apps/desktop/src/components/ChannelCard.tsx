import { useId, useState } from 'react'
import { ChevronDown, Copy, ExternalLink, MessageCircle, Send, Slack } from 'lucide-react'
import { type Bootstrap, type ChannelChat, type ChannelLogin } from '../api'
import { useApi } from '../workspace'
import { useLedHere } from '../openedConnection'
import { useI18n, type MessageKey } from '../i18n'
import { defaultModelOf } from '../../../../packages/core/src/settings/settings'
import { errorText } from '../i18n/said'
import { everyModel } from '../modelChoice'
import { SLACK_MANIFEST } from '../../../../packages/core/src/adapters/slackManifest'
import { Disclosure, StatusPill, Toggle, stamp, useAction, type ViewProps } from './ui'

type Channel = Bootstrap['channels'][number]
type Chat = NonNullable<Channel['chats']>[number]
type Other = NonNullable<Channel['others']>[number]
/** Shows that a chat is the one of the user, because only someone who sees this screen can send it. */
const newCode = () => 'solum-'+Array.from(crypto.getRandomValues(new Uint8Array(8)),byte=>byte.toString(16).padStart(2,'0')).join('')

const MANIFEST = JSON.stringify(SLACK_MANIFEST,null,2)

/** The app belongs to the user, so it has to be made in Slack. The manifest sets everything but the two tokens. */
function SlackSteps() {
  const {t} = useI18n()
  const [note,setNote] = useState<MessageKey>()
  const copy = async () => { try { await navigator.clipboard.writeText(MANIFEST); setNote('Copied') } catch { setNote('Select and copy manually') } }
  return <>
    <p className="muted">{t('Needs a Slack app of your own, which you make once. It works in one workspace, and only for direct messages with it. Slack and the admins of the workspace may be able to read what you write there and what Solum answers.')}</p>
    <ol className="list-decimal pl-5 space-y-2">
      <li><a className="inline-flex items-center gap-1 text-accent hover:underline" href="https://api.slack.com/apps" target="_blank" rel="noreferrer">{t('Open your apps in Slack')}<ExternalLink/></a>
        <span className="block">{t('Choose Create New App, then From a manifest, and paste this:')}</span>
        <span className="flex items-center gap-2 flex-wrap my-1"><button type="button" className="btn" onClick={()=>void copy()}><Copy/>{t('Copy manifest')}</button><span role="status" className="muted">{note && t(note)}</span></span>
        <Disclosure title={t('Show manifest')}><pre className="whitespace-pre overflow-auto max-h-56 select-all" tabIndex={0}><code>{MANIFEST}</code></pre></Disclosure></li>
      <li>{t('Under Basic Information, App-Level Tokens, generate a token with the scope connections:write.')}</li>
      <li>{t('Under Install App, install it in your workspace, and copy the Bot User OAuth Token.')}</li>
    </ol>
  </>
}

/** Where only a number or a member ID says who it is, with the name before it. */
const called = ({name,people}:{name:string;people:string[]}) => people.includes(name)||people.length!==1||people[0]!.includes('@') ? name : `${name} (${people[0]})`

/**
 * First the chats of the user's own server, then one of them. Nothing is saved before the last step. With `like`, it is another chat over
 * the login of one that is connected. `wanted` is one that the user has just said yes to: where a messenger shows who it is, only the last step is left.
 */
function ConnectChat({channel,refresh,like,wanted,close}:{channel:Channel;like?:string;wanted?:ChannelChat;close?:()=>void} & Pick<ViewProps,'refresh'>) {
  const api = useApi()
  const {t} = useI18n()
  const group = useId()
  const [url,setUrl] = useState('http://127.0.0.1:1234')
  const [password,setPassword] = useState('')
  const telegram = channel.id==='telegram', slack = channel.id==='slack', byCode = telegram||slack
  const [chats,setChats] = useState<ChannelChat[]>()
  const [picked,setPicked] = useState<ChannelChat|undefined>(byCode?undefined:wanted)
  const [names,setNames] = useState('')
  const {busy,error,run} = useAction()
  const [appToken,setAppToken] = useState('')
  const [code] = useState(newCode)
  const login:ChannelLogin = like ? {url:'',password:'',like,...(byCode&&{code})} : byCode ? {url:'',password:slack?`${password.trim()} ${appToken.trim()}`:password.trim(),code} : {url:url.trim(),password}
  const forget = () => { setChats(undefined); setPicked(undefined) }

  return <form className="space-y-3 border-t pt-3" onSubmit={e=>{
    e.preventDefault()
    void run('chats',async()=>{ forget(); const found = (await api.channelChats(channel.id,login)).chats; setChats(found); if(byCode&&found.length===1) setPicked(found[0]) })
  }}>
    {telegram ? <>
      {!like && <><p className="muted">{t('Make a bot with BotFather in Telegram, and use it for Solum alone. Telegram can read what you write to a bot and what Solum answers.')}</p>
      <label className="block space-y-1"><span>{t('Token of the bot')}</span>
        <input className="field" type="password" autoComplete="off" required value={password} disabled={!!busy} onChange={e=>{setPassword(e.target.value);forget()}}/></label></>}
      <p>{t('Send this code to your bot in Telegram, so that Solum knows which chat is yours:')} <code className="select-all break-all">{code}</code></p>
      <button className="btn" disabled={!!busy||(!like&&!password.trim())}>{t(busy==='chats'?'Looking for your chat…':'Find my chat')}</button>
      {chats && !chats.length && <p>{t('The code has not arrived. Send it to your bot in a private chat, then look again.')}</p>}
    </> : slack ? <>
      {!like && <><SlackSteps/>
      <label className="block space-y-1"><span>{t('Bot token (starts with xoxb-)')}</span>
        <input className="field" type="password" autoComplete="off" required value={password} disabled={!!busy} onChange={e=>{setPassword(e.target.value);forget()}}/></label>
      <label className="block space-y-1"><span>{t('App-level token (starts with xapp-)')}</span>
        <input className="field" type="password" autoComplete="off" required value={appToken} disabled={!!busy} onChange={e=>{setAppToken(e.target.value);forget()}}/></label></>}
      <p>{t('Send this code to your app in Slack, as a direct message, so that Solum knows which chat is yours:')} <code className="select-all break-all">{code}</code></p>
      <button className="btn" disabled={!!busy||(!like&&(!password.trim()||!appToken.trim()))}>{t(busy==='chats'?'Looking for your chat…':'Find my chat')}</button>
      {chats && !chats.length && <p>{t('Solum does not see the code. Send it to your app as a direct message, not in a thread, then look again.')}</p>}
    </> : wanted ? null : <>
    {!like && <><p className="muted">{t('Needs BlueBubbles Server on a Mac. Messages on that Mac has to use another account than the one you write from, because Solum does not answer messages from that account.')}</p>
    <label className="block space-y-1"><span>{t('Address of BlueBubbles Server')}</span>
      <input className="field" required value={url} disabled={!!busy} onChange={e=>{setUrl(e.target.value);forget()}}/></label>
    <label className="block space-y-1"><span>{t('Password of BlueBubbles Server')}</span>
      <input className="field" type="password" autoComplete="off" required value={password} disabled={!!busy} onChange={e=>{setPassword(e.target.value);forget()}}/></label></>}
    <button className="btn" disabled={!!busy||(!like&&(!url.trim()||!password))}>{t(busy==='chats'?'Looking for chats…':'Show chats')}</button>
    {chats && !chats.length && <p>{t(like?'No other chats found. Send a message to that account from there first.':'No iMessage chats found. Send a message to that account first.')}</p>}
    </>}
    {!!chats?.length && <fieldset className="space-y-2" disabled={!!busy}>
      <legend>{t('Chat that Solum answers')}</legend>
      <div className="max-h-56 overflow-auto divide-y">{chats.map(chat=><label key={chat.id} className="flex items-start gap-2 py-2">
        <input type="radio" name={group} checked={picked?.id===chat.id} onChange={()=>setPicked(chat)}/>
        <span className="min-w-0 break-words">{chat.name}{chat.name!==chat.people.join(', ') && <span className="muted block">{chat.people.join(', ')}</span>}</span>
      </label>)}</div>
    </fieldset>}
    {picked && <div role="group" aria-label={t('Connect this chat?')} className="warning rounded-lg p-3 space-y-2">
      <p>{t(slack?'Is this your member ID? Your profile in Slack has it under “Copy member ID”. This account can ask Solum about everything it knows, and reads every answer:':telegram?'Is this your Telegram account? It can ask Solum about everything it knows, and reads every answer:':'Are all of these addresses yours? Each of them can ask Solum about everything it knows, and reads every answer:')}</p>
      <ul className="list-disc pl-5">{picked.people.map(address=><li key={address} className="break-all">{byCode&&picked.name!==address?`${picked.name} (${address})`:address}</li>)}</ul>
      <p>{t('For an answer, Solum looks in your memory and your records: tasks, events, notes, meetings and captured screens. It only reads there. What your rules exclude stays out.')}</p>
      <p>{t('So that you can go on where you left off, Solum keeps the last 12 answers of the chat in mind, for a day at most and only until it is closed. It saves none of this text.')}</p>
      {telegram && <p>{t(like?'Solum answers what you write there from now on.':'Solum answers what you write from now on. Messages that wait for this bot now are dropped.')}</p>}
      {slack && <p>{t('Solum answers what you write from now on. A message in a thread is answered there.')}</p>}
      {!byCode && <><label className="block space-y-1"><span>{t('Answer only messages that start with (optional)')}</span>
        <input className="field" value={names} disabled={!!busy} placeholder={t('Such as Solum')} onChange={e=>setNames(e.target.value)}/></label>
      <p>{t('Does another assistant answer in this chat? Then give Solum a name here, and set the other one to leave such messages alone. Otherwise both of them answer.')}</p></>}
      <div className="actions"><button type="button" className="btn" disabled={!!busy} onClick={()=>wanted&&!byCode?close?.():setPicked(undefined)}>{t('Cancel')}</button>
        <button type="button" className="btn primary" disabled={!!busy} onClick={()=>void run('connect',async()=>{
          await api.connectChannel(channel.id,login,picked,names.split(',').map(name=>name.trim()).filter(Boolean))
          setPassword('');setAppToken('')
          close?.()
          await refresh()
        })}>{t('Yes, connect')}</button></div>
    </div>}
    {!picked && close && <button type="button" className="btn" disabled={!!busy} onClick={close}>{t('Cancel')}</button>}
    {error && <p role="alert">{error}</p>}
  </form>
}

/** A connected chat of any messenger, named with it. */
interface Named { chat: Chat; name: string }
const connectedChats = (channels:Channel[]):Named[] => channels.flatMap(({name,chats = []})=>chats.map(chat=>({chat,name:`${name}: ${called(chat)}`})))
const namesOf = (chats:Named[]) => chats.map(({name})=>name).join(', ')

/** The user says that they are the same person in some of the connected chats. Solum never offers it for a chat that they have not connected with a yes. */
function JoinChats({chat,all,refresh,close}:{chat:Chat;/** Those that can be put together, this one among them. */all:Named[];close:()=>void} & Pick<ViewProps,'refresh'>) {
  const api = useApi()
  const {t} = useI18n()
  const {busy,error,run} = useAction(refresh)
  const [more,setMore] = useState<string[]>([])
  const fixed = (one:Chat) => one.id===chat.id||!!one.joined
  const chosen = all.filter(({chat:one})=>fixed(one)||more.includes(one.id)), ids = chosen.map(({chat:one})=>one.id)
  // On from the start only where each of them has its yes already. The answer counts for exactly the chats that stood beside it.
  const [said,setSaid] = useState<{ids:string;on:boolean}>()
  const records = said?.ids===ids.join() ? said.on : chosen.every(({chat:one})=>one.records)
  return <div role="group" aria-label={t('Are you alone in each of these chats?')} className="warning rounded-lg p-3 space-y-2">
    <p>{t('Are you alone in each of these chats?')}</p>
    <div>{all.map(({chat:one,name})=><label key={one.id} className="flex items-start gap-2 py-1">
      <input type="checkbox" checked={ids.includes(one.id)} disabled={!!busy||fixed(one)} onChange={e=>setMore(e.target.checked?[...more,one.id]:more.filter(id=>id!==one.id))}/><span className="min-w-0 break-words">{name}</span></label>)}</div>
    <p>{t('Choose only chats where nobody but you reads and writes. Solum then remembers them as one: what was said in one can come up in an answer in another, and then that messenger has it too. That is the last 12 answers, for a day at most and only until Solum is closed. What was said before is forgotten.')}</p>
    <p>{t('An answer still goes only to the chat where you asked. Each chat keeps its own switch, limits and pause.')}</p>
    {ids.length>1 && <><label className="flex items-start gap-2"><input type="checkbox" checked={records} disabled={!!busy} onChange={e=>setSaid({ids:ids.join(),on:e.target.checked})}/>
      <span className="min-w-0 break-words">{t('Look in your records too, in all of these: {names}',{names:namesOf(chosen)})}</span></label>
    <p className="muted">{t('When this is off, no answer in any of them comes from your records.')}</p></>}
    <div className="actions"><button type="button" className="btn" disabled={!!busy} onClick={close}>{t('Cancel')}</button>
      <button type="button" className="btn primary" disabled={!!busy||ids.length<2} onClick={()=>void run('join',async()=>{await api.joinChats(ids,records);close()})}>{t('Yes, all of these are me')}</button></div>
    {error && <p role="alert">{error}</p>}
  </div>
}

/** What there is to say and do about one chat. With `alone`, its switch is the one of the whole card. */
function ConnectedChat({channel,chat,alone,athome,all,refresh}:{channel:Channel;chat:Chat;alone:boolean;/** No records go into a messenger while that is so. */athome:boolean;/** The chats of all messengers. */all:Named[]} & Pick<ViewProps,'refresh'>) {
  const api = useApi()
  const {t,locale} = useI18n()
  const [leaving,setLeaving] = useState(false)
  const [joining,setJoining] = useState(false)
  const {busy,error,run} = useAction(refresh)
  // With a second address in it, somebody else can be there, so it is never offered.
  const able = all.filter(({chat:one})=>one.people.length===1), mine = able.some(({chat:one})=>one.id===chat.id)
  const together = chat.joined ? all.filter(({chat:one})=>one.joined) : [], others = together.filter(({chat:one})=>one.id!==chat.id)
  // The user saw exactly these names when they switched it on, so another chat with them asks again.
  const [asking,setAsking] = useState<string>()
  const shown = together.map(({chat:one})=>one.id).join()
  const name = alone ? channel.name : called(chat), look = t('Look in your records too')
  return <div className={alone?'space-y-2':'space-y-2 py-2'}>
    <div className="flex items-start gap-2"><p className="min-w-0 break-words">{t('Solum answers in the chat {name}.',{name:alone?chat.name:name})}</p>
      {!alone && <span className="ml-auto"><Toggle label={t('Answer in {name}',{name})} checked={chat.enabled} disabled={!!busy} onChange={on=>void run('switch',()=>api.switchChannel(channel.id,on,chat.id))}/></span>}</div>
    {!!chat.names.length && <p className="break-words">{t('Only messages that start with {names}.',{names:chat.names.join(', ')})}</p>}
    <label className="flex items-center gap-2"><Toggle label={alone?look:`${look}: ${name}`} checked={chat.records} disabled={!!busy} onChange={on=>on&&others.length?setAsking(shown):void run('records',()=>api.letChannelRead(channel.id,on,chat.id))}/>{look}</label>
    {!!others.length&&asking===shown&&!chat.records && <div role="group" aria-label={look} className="warning rounded-lg p-3 space-y-2">
      <p className="break-words">{t('May answers with your records go to all of these chats: {names}?',{names:namesOf(together)})}</p>
      <div className="actions"><button type="button" className="btn" disabled={!!busy} onClick={()=>setAsking(undefined)}>{t('Cancel')}</button>
        <button type="button" className="btn primary" disabled={!!busy} onClick={()=>void run('records',async()=>{await api.letChannelRead(channel.id,true,chat.id,shown.split(','));setAsking(undefined)})}>{t('Yes, in all of them')}</button></div>
    </div>}
    <p className="muted">{chat.records ? t('It also reads your tasks, events, notes, meetings and captured screens, as on Home, and changes nothing there.') : t('It does not read your tasks, events, notes, meetings and captured screens. Switch this on if answers with them may go to {name}.',{name:channel.name})}
      {chat.records && athome && ' '+t('Not at the moment, because you keep Home on this computer in the settings.')}</p>
    {chat.enabled && chat.problem && <p role="alert">{errorText(chat.problem,chat.problemText,locale)}</p>}
    {chat.enabled && chat.checkedAt && <p className="muted">{t('Last checked {time}',{time:stamp(chat.checkedAt,locale)})}</p>}
    {!!others.length && <p className="break-words">{t('One person with {names}. They share what was said last and the switch for your records.',{names:namesOf(others)})}</p>}
    {joining ? <JoinChats chat={chat} all={able} refresh={refresh} close={()=>setJoining(false)}/>
      : others.length ? <button className="btn" disabled={!!busy} aria-label={`${t('Keep this chat apart again')}: ${name}`} onClick={()=>void run('part',()=>api.partChat(chat.id))}>{t('Keep this chat apart again')}</button>
      : mine&&able.length>1 && <button className="btn" disabled={!!busy} aria-label={`${t('Put together with my other chats…')} ${name}`} onClick={()=>setJoining(true)}>{t('Put together with my other chats…')}</button>}
    {leaving ? <div role="group" aria-label={t('Disconnect {name}',{name})} className="space-y-2">
      <p>{t(alone?'Solum forgets this chat and the password. Messages that were sent stay where they are.':'Solum forgets this chat. Messages that were sent stay where they are.')}</p>
      <div className="actions"><button className="btn" disabled={!!busy} onClick={()=>setLeaving(false)}>{t('Cancel')}</button>
        <button className="btn danger" disabled={!!busy} onClick={()=>void run('disconnect',async()=>{await api.disconnectChannel(channel.id,chat.id);setLeaving(false)})}>{t('Disconnect')}</button></div>
    </div> : <button className="btn" disabled={!!busy} aria-label={t('Disconnect {name}',{name})} onClick={()=>setLeaving(true)}>{t('Disconnect')}</button>}
    {error && <p role="alert">{error}</p>}
  </div>
}

/** Somebody has written where Solum does not answer. It says who, and not what, and nothing goes there before a yes. */
function OtherChat({channel,other,refresh,add}:{channel:Channel;other:Other;add:()=>void} & Pick<ViewProps,'refresh'>) {
  const api = useApi()
  const {t} = useI18n()
  const {busy,error,run} = useAction(refresh)
  const name = called(other.chat)
  return <div role="group" aria-label={t('Messages from {name}',{name})} className="warning rounded-lg p-3 space-y-2">
    <p className="break-words">{t('There are also messages from {name}. Answer there too?',{name})}</p>
    <p>{t('Solum has sent nothing there and kept nothing of what was written. If you do not know who that is, choose No.')}</p>
    <div className="actions"><button className="btn" disabled={!!busy} aria-label={t('No, not {name}',{name})} onClick={()=>void run('leave',()=>api.leaveOtherChat(channel.id,other.id))}>{t('No')}</button>
      <button className="btn" disabled={!!busy} onClick={add}>{t('Answer there too…')}</button></div>
    {error && <p role="alert">{error}</p>}
  </div>
}

export function ChannelCard({channel,data,refresh,expanded,onExpand}:{channel:Channel;expanded:boolean;onExpand:(open:boolean)=>void} & ViewProps) {
  const api = useApi()
  const {t} = useI18n()
  /** Another chat is being connected: one that somebody wrote in, or one that the user looks for. */
  const [adding,setAdding] = useState<Other|'any'>()
  const {busy,error,run} = useAction(refresh)
  const {chats = [],others = []} = channel, [first] = chats, alone = chats.length===1
  const asked = defaultModelOf(data.settings.models)
  const model = everyModel(data).find(({id})=>id===asked)?.name ?? asked
  const panel = useId(), [visited,setVisited] = useState(false)
  const led = useLedHere(channel.id,undefined,()=>{setVisited(true);onExpand(true)})
  const Icon = channel.id==='slack'?Slack:channel.id==='telegram'?Send:MessageCircle
  const status = !channel.available?'Not available yet.':!channel.configured?'Not configured':!channel.enabled?'Disabled':channel.problem?'Needs a look':'Enabled'
  const {homeLocalOnly,privateMode,privateLocalOnly} = data.settings.privacy, athome = homeLocalOnly||privateMode&&privateLocalOnly

  return <article className="card space-y-2" ref={led} tabIndex={-1}>
    <button type="button" className="flex w-full items-center gap-3 text-start" aria-label={channel.name} aria-expanded={expanded} aria-controls={panel}
      onClick={()=>{setVisited(true);onExpand(!expanded)}}>
      <Icon aria-hidden="true" className="text-accent shrink-0"/><span className="min-w-0 flex-1"><strong>{channel.name}</strong><span className="muted block">{t('Get answers in the chats you choose.')}</span></span>
      <StatusPill tone={!channel.enabled?'neutral':channel.problem?'warning':'success'}>{t(status)}</StatusPill>
      <ChevronDown aria-hidden="true" className={expanded?'rotate-180':''}/>
    </button>
    <div id={panel} hidden={!expanded}>
      {(expanded||visited)&&<div className="space-y-3 border-t pt-3">
      {first && alone && <label className="flex items-center gap-2"><Toggle label={t('Answer in {name}',{name:channel.name})} checked={first.enabled} disabled={!!busy} onChange={on=>void run('switch',()=>api.switchChannel(channel.id,on,first.id))}/>{t('Answer in {name}',{name:channel.name})}</label>}
      <a className="inline-flex items-center gap-1 text-accent hover:underline" href={channel.docsUrl} target="_blank" rel="noreferrer">{channel.protocol}<ExternalLink/></a>
      {!channel.available ? <p className="muted">{t('Not available yet.')}</p> : !first ? <ConnectChat channel={channel} refresh={refresh}/> : <>
        <div className="divide-y">{chats.map(chat=><ConnectedChat key={chat.id} channel={channel} chat={chat} alone={alone} athome={athome} all={connectedChats(data.channels)} refresh={refresh}/>)}</div>
        <p className="muted">{t('{model} answers. It gets the message, the last ones before it, and what fits it in your memory.',{model})}</p>
        {!adding && others.map(other=><OtherChat key={other.id} channel={channel} other={other} refresh={refresh} add={()=>setAdding(other)}/>)}
        {adding ? <ConnectChat key={adding==='any'?adding:adding.id} channel={channel} refresh={refresh} like={first.id} wanted={adding==='any'?undefined:adding.chat} close={()=>setAdding(undefined)}/>
          : <button className="btn" onClick={()=>setAdding('any')}>{t('Answer in another chat too…')}</button>}
      </>}
      {error && <p role="alert">{error}</p>}
      </div>}
    </div>
  </article>
}
