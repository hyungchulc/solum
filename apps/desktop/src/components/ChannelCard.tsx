import { useId, useState } from 'react'
import { Copy, ExternalLink, Send } from 'lucide-react'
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
        <Disclosure title={t('Show manifest')}><pre className="text-xs overflow-auto max-h-56 select-all" tabIndex={0}>{MANIFEST}</pre></Disclosure></li>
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

/** What there is to say and do about one chat. With `alone`, its switch is the one of the whole card. */
function ConnectedChat({channel,chat,alone,athome,refresh}:{channel:Channel;chat:Chat;alone:boolean;/** No records go into a messenger while that is so. */athome:boolean} & Pick<ViewProps,'refresh'>) {
  const api = useApi()
  const {t,locale} = useI18n()
  const [leaving,setLeaving] = useState(false)
  const {busy,error,run} = useAction(refresh)
  const name = alone ? channel.name : called(chat), look = t('Look in your records too')
  return <div className={alone?'space-y-2':'space-y-2 py-2'}>
    <div className="flex items-start gap-2"><p className="min-w-0 break-words">{t('Solum answers in the chat {name}.',{name:alone?chat.name:name})}</p>
      {!alone && <span className="ml-auto"><Toggle label={t('Answer in {name}',{name})} checked={chat.enabled} disabled={!!busy} onChange={on=>void run('switch',()=>api.switchChannel(channel.id,on,chat.id))}/></span>}</div>
    {!!chat.names.length && <p className="break-words">{t('Only messages that start with {names}.',{names:chat.names.join(', ')})}</p>}
    <label className="flex items-center gap-2"><Toggle label={alone?look:`${look}: ${name}`} checked={chat.records} disabled={!!busy} onChange={on=>void run('records',()=>api.letChannelRead(channel.id,on,chat.id))}/>{look}</label>
    <p className="muted">{chat.records ? t('It also reads your tasks, events, notes, meetings and captured screens, as on Home, and changes nothing there.') : t('It does not read your tasks, events, notes, meetings and captured screens. Switch this on if answers with them may go to {name}.',{name:channel.name})}
      {chat.records && athome && ' '+t('Not at the moment, because you keep Home on this computer in the settings.')}</p>
    {chat.enabled && chat.problem && <p role="alert">{errorText(chat.problem,chat.problemText,locale)}</p>}
    {chat.enabled && chat.checkedAt && <p className="muted">{t('Last checked {time}',{time:stamp(chat.checkedAt,locale)})}</p>}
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

export function ChannelCard({channel,data,refresh}:{channel:Channel} & ViewProps) {
  const api = useApi()
  const {t} = useI18n()
  /** Another chat is being connected: one that somebody wrote in, or one that the user looks for. */
  const [adding,setAdding] = useState<Other|'any'>()
  const {busy,error,run} = useAction(refresh)
  const {chats = [],others = []} = channel, [first] = chats, alone = chats.length===1
  const asked = defaultModelOf(data.settings.models)
  const model = everyModel(data).find(({id})=>id===asked)?.name ?? asked
  const led = useLedHere(channel.id)
  const {homeLocalOnly,privateMode,privateLocalOnly} = data.settings.privacy, athome = homeLocalOnly||privateMode&&privateLocalOnly

  return <article className="card space-y-2" ref={led} tabIndex={-1}>
    <div className="flex items-center gap-2 flex-wrap">
      <Send className="text-accent"/><h3>{channel.name}</h3>
      <span className="ml-auto flex items-center gap-2">
        <StatusPill tone={!channel.enabled?'neutral':channel.problem?'warning':'success'}>{t(!channel.configured?'Not configured':!channel.enabled?'Disabled':channel.problem?'Needs a look':'Enabled')}</StatusPill>
        {first && alone && <Toggle label={t('Answer in {name}',{name:channel.name})} checked={first.enabled} disabled={!!busy} onChange={on=>void run('switch',()=>api.switchChannel(channel.id,on,first.id))}/>}
      </span>
    </div>
    <a className="inline-flex items-center gap-1 text-accent hover:underline" href={channel.docsUrl} target="_blank" rel="noreferrer">{channel.protocol}<ExternalLink/></a>
    {!channel.available ? <p className="muted">{t('Not available yet.')}</p> : !first ? <ConnectChat channel={channel} refresh={refresh}/> : <>
      <div className="divide-y">{chats.map(chat=><ConnectedChat key={chat.id} channel={channel} chat={chat} alone={alone} athome={athome} refresh={refresh}/>)}</div>
      <p className="muted">{t('{model} answers. It gets the message, the last ones before it, and what fits it in your memory.',{model})}</p>
      {!adding && others.map(other=><OtherChat key={other.id} channel={channel} other={other} refresh={refresh} add={()=>setAdding(other)}/>)}
      {adding ? <ConnectChat key={adding==='any'?adding:adding.id} channel={channel} refresh={refresh} like={first.id} wanted={adding==='any'?undefined:adding.chat} close={()=>setAdding(undefined)}/>
        : <button className="btn" onClick={()=>setAdding('any')}>{t('Answer in another chat too…')}</button>}
    </>}
    {error && <p role="alert">{error}</p>}
  </article>
}
