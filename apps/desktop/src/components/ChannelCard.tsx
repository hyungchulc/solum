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

/** First the chats of the user's own server, then one of them. Nothing is saved before the last step. */
function ConnectChat({channel,refresh}:{channel:Channel} & Pick<ViewProps,'refresh'>) {
  const api = useApi()
  const {t} = useI18n()
  const group = useId()
  const [url,setUrl] = useState('http://127.0.0.1:1234')
  const [password,setPassword] = useState('')
  const [chats,setChats] = useState<ChannelChat[]>()
  const [picked,setPicked] = useState<ChannelChat>()
  const [names,setNames] = useState('')
  const {busy,error,run} = useAction()
  const [appToken,setAppToken] = useState('')
  const telegram = channel.id==='telegram', slack = channel.id==='slack', byCode = telegram||slack
  const [code] = useState(newCode)
  const login:ChannelLogin = byCode ? {url:'',password:slack?`${password.trim()} ${appToken.trim()}`:password.trim(),code} : {url:url.trim(),password}
  const forget = () => { setChats(undefined); setPicked(undefined) }

  return <form className="space-y-3 border-t pt-3" onSubmit={e=>{
    e.preventDefault()
    void run('chats',async()=>{ forget(); const found = (await api.channelChats(channel.id,login)).chats; setChats(found); if(byCode&&found.length===1) setPicked(found[0]) })
  }}>
    {telegram ? <>
      <p className="muted">{t('Make a bot with BotFather in Telegram, and use it for Solum alone. Telegram can read what you write to a bot and what Solum answers.')}</p>
      <label className="block space-y-1"><span>{t('Token of the bot')}</span>
        <input className="field" type="password" autoComplete="off" required value={password} disabled={!!busy} onChange={e=>{setPassword(e.target.value);forget()}}/></label>
      <p>{t('Send this code to your bot in Telegram, so that Solum knows which chat is yours:')} <code className="select-all break-all">{code}</code></p>
      <button className="btn" disabled={!!busy||!password.trim()}>{t(busy==='chats'?'Looking for your chat…':'Find my chat')}</button>
      {chats && !chats.length && <p>{t('The code has not arrived. Send it to your bot in a private chat, then look again.')}</p>}
    </> : slack ? <>
      <SlackSteps/>
      <label className="block space-y-1"><span>{t('Bot token (starts with xoxb-)')}</span>
        <input className="field" type="password" autoComplete="off" required value={password} disabled={!!busy} onChange={e=>{setPassword(e.target.value);forget()}}/></label>
      <label className="block space-y-1"><span>{t('App-level token (starts with xapp-)')}</span>
        <input className="field" type="password" autoComplete="off" required value={appToken} disabled={!!busy} onChange={e=>{setAppToken(e.target.value);forget()}}/></label>
      <p>{t('Send this code to your app in Slack, as a direct message, so that Solum knows which chat is yours:')} <code className="select-all break-all">{code}</code></p>
      <button className="btn" disabled={!!busy||!password.trim()||!appToken.trim()}>{t(busy==='chats'?'Looking for your chat…':'Find my chat')}</button>
      {chats && !chats.length && <p>{t('Solum does not see the code. Send it to your app as a direct message, not in a thread, then look again.')}</p>}
    </> : <>
    <p className="muted">{t('Needs BlueBubbles Server on a Mac. Messages on that Mac has to use another account than the one you write from, because Solum does not answer messages from that account.')}</p>
    <label className="block space-y-1"><span>{t('Address of BlueBubbles Server')}</span>
      <input className="field" required value={url} disabled={!!busy} onChange={e=>{setUrl(e.target.value);forget()}}/></label>
    <label className="block space-y-1"><span>{t('Password of BlueBubbles Server')}</span>
      <input className="field" type="password" autoComplete="off" required value={password} disabled={!!busy} onChange={e=>{setPassword(e.target.value);forget()}}/></label>
    <button className="btn" disabled={!!busy||!url.trim()||!password}>{t(busy==='chats'?'Looking for chats…':'Show chats')}</button>
    {chats && !chats.length && <p>{t('No iMessage chats found. Send a message to that account first.')}</p>}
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
      {telegram && <p>{t('Solum answers what you write from now on. Messages that wait for this bot now are dropped.')}</p>}
      {slack && <p>{t('Solum answers what you write from now on. A message in a thread is answered there.')}</p>}
      {!byCode && <><label className="block space-y-1"><span>{t('Answer only messages that start with (optional)')}</span>
        <input className="field" value={names} disabled={!!busy} placeholder={t('Such as Solum')} onChange={e=>setNames(e.target.value)}/></label>
      <p>{t('Does another assistant answer in this chat? Then give Solum a name here, and set the other one to leave such messages alone. Otherwise both of them answer.')}</p></>}
      <div className="actions"><button type="button" className="btn" disabled={!!busy} onClick={()=>setPicked(undefined)}>{t('Cancel')}</button>
        <button type="button" className="btn primary" disabled={!!busy} onClick={()=>void run('connect',async()=>{
          await api.connectChannel(channel.id,login,picked,names.split(',').map(name=>name.trim()).filter(Boolean))
          setPassword('');setAppToken('')
          await refresh()
        })}>{t('Yes, connect')}</button></div>
    </div>}
    {error && <p role="alert">{error}</p>}
  </form>
}

export function ChannelCard({channel,data,refresh}:{channel:Channel} & ViewProps) {
  const api = useApi()
  const {t,locale} = useI18n()
  const [leaving,setLeaving] = useState(false)
  const {busy,error,run} = useAction(refresh)
  const {chat} = channel
  const asked = defaultModelOf(data.settings.models)
  const model = everyModel(data).find(({id})=>id===asked)?.name ?? asked
  const led = useLedHere(channel.id)
  const {homeLocalOnly,privateMode,privateLocalOnly} = data.settings.privacy, athome = homeLocalOnly||privateMode&&privateLocalOnly
  const enable = (on:boolean) => run('switch',()=>api.switchChannel(channel.id,on))

  return <article className="card space-y-2" ref={led} tabIndex={-1}>
    <div className="flex items-center gap-2 flex-wrap">
      <Send className="text-accent"/><h3>{channel.name}</h3>
      <span className="ml-auto flex items-center gap-2">
        <StatusPill tone={!channel.enabled?'neutral':channel.problem?'warning':'success'}>{t(!channel.configured?'Not configured':!channel.enabled?'Disabled':channel.problem?'Needs a look':'Enabled')}</StatusPill>
        {chat && <Toggle label={t('Answer in {name}',{name:channel.name})} checked={channel.enabled} disabled={!!busy} onChange={on=>void enable(on)}/>}
      </span>
    </div>
    <a className="inline-flex items-center gap-1 text-accent hover:underline" href={channel.docsUrl} target="_blank" rel="noreferrer">{channel.protocol}<ExternalLink/></a>
    {!channel.available ? <p className="muted">{t('Not available yet.')}</p> : !chat ? <ConnectChat channel={channel} refresh={refresh}/> : <>
      <p className="break-words">{t('Solum answers in the chat {name}.',{name:chat.name})}</p>
      {!!chat.names.length && <p className="break-words">{t('Only messages that start with {names}.',{names:chat.names.join(', ')})}</p>}
      <p className="muted">{t('{model} answers. It gets the message, the last ones before it, and what fits it in your memory.',{model})}</p>
      <label className="flex items-center gap-2"><Toggle label={t('Look in your records too')} checked={chat.records} disabled={!!busy} onChange={on=>void run('records',()=>api.letChannelRead(channel.id,on))}/>{t('Look in your records too')}</label>
      <p className="muted">{chat.records ? t('It also reads your tasks, events, notes, meetings and captured screens, as on Home, and changes nothing there.') : t('It does not read your tasks, events, notes, meetings and captured screens. Switch this on if answers with them may go to {name}.',{name:channel.name})}
        {chat.records && athome && ' '+t('Not at the moment, because you keep Home on this computer in the settings.')}</p>
      {channel.enabled && channel.problem && <p role="alert">{errorText(channel.problem,channel.problemText,locale)}</p>}
      {channel.enabled && channel.checkedAt && <p className="muted">{t('Last checked {time}',{time:stamp(channel.checkedAt,locale)})}</p>}
      {leaving ? <div role="group" aria-label={t('Disconnect {name}',{name:channel.name})} className="space-y-2">
        <p>{t('Solum forgets this chat and the password. Messages that were sent stay where they are.')}</p>
        <div className="actions"><button className="btn" disabled={!!busy} onClick={()=>setLeaving(false)}>{t('Cancel')}</button>
          <button className="btn danger" disabled={!!busy} onClick={()=>void run('disconnect',async()=>{await api.disconnectChannel(channel.id);setLeaving(false)})}>{t('Disconnect')}</button></div>
      </div> : <button className="btn" disabled={!!busy} aria-label={t('Disconnect {name}',{name:channel.name})} onClick={()=>setLeaving(true)}>{t('Disconnect')}</button>}
    </>}
    {error && <p role="alert">{error}</p>}
  </article>
}
