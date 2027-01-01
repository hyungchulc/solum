import { serverSummary, useConnectionSummaries, type ConnectionSummary } from '../connectionSummaries'
import { GoogleAccountsPanel } from './GoogleAccountsPanel'
import { useEffect, useRef, useState, useSyncExternalStore, type FormEvent } from 'react'
import { ArrowLeft, Blocks, CalendarDays, ChevronRight, ContactRound, Folder, Grid2X2, Mail, MapPin, Monitor, Network, NotebookText, Plug, Search, Smartphone, Wrench, type LucideIcon } from 'lucide-react'
import { endpoint, type McpServerCheck } from '../api'
import { openedConnection } from '../openedConnection'
import { usesManagedDaemon } from '../daemonConnection'
import { useApi } from '../workspace'
import { useComputer } from '../computer'
import { useI18n, type MessageKey } from '../i18n'
import { errorText, said } from '../i18n/said'
import { NOTE_TEXTS } from '../../../../packages/core/src/texts'
import { AgentAsks } from './AgentAsks'
import { AgentInbox } from './AgentInbox'
import { AppleConnections } from './AppleConnections'
import { AppleContacts } from './AppleContacts'
import { AppleMail } from './AppleMail'
import { AppleLocation } from './AppleLocation'
import { AppleNotes } from './AppleNotes'
import { CalendarAccounts } from './CalendarAccounts'
import { PairedDevices } from './PairedDevices'
import { AppPluginsSection } from './AppPlugins'
import { ChannelCard } from './ChannelCard'
import { ExtensionsSection } from './Extensions'
import { LocalAgents } from './LocalAgents'
import { McpAnswer, McpServersSection } from './McpServers'
import { AiProgramsPanel } from './AiProgramsPanel'
import { RegisteredMemoryCatalog } from './RegisteredMemoryCatalog'
import { CopyText, Disclosure, StatusPill, Toggle, errorMessage, stamp, useAction, type ViewProps } from './ui'

function AgentBridgeConfig({data,refresh}:ViewProps) {
  const {t,locale} = useI18n(), api = useApi()
  const {busy,error,run} = useAction(refresh)
  const config = data.grokBotMcpConfig, {command,seenAt} = data.grokBotBridge, bridge = data.settings.connections.tailscaleBridgeEnabled

  return <div className="space-y-3">
    <div className="flex items-center justify-between gap-2 border-t pt-3">
      {t('Tailscale SSH VM Bridge')}
      <Toggle label={t('Tailscale SSH VM Bridge')} checked={bridge} disabled={!!busy} onChange={on=>void run('bridge',()=>api.updateSettings({connections:{tailscaleBridgeEnabled:on}}))}/>
    </div>
    {error && <p role="alert">{error}</p>}
    {bridge && <>
      <p className="muted">{t('Run this on the VM with your Solum host’s Tailscale SSH address. Keep the tunnel open while the agent uses it.')}</p>
      <CopyText text={command}/>
      <p role="status">{seenAt ? t('An agent last asked through the bridge at {time}.',{time:stamp(seenAt,locale)}) : t('No agent has asked through the bridge since Solum started. Solum opens no tunnel itself, and sees the bridge only when it is used.')}</p>
    </>}
    <p className="muted">{t(bridge?'Forwarded MCP URL on the VM':'Local MCP URL')}</p>
    <CopyText text={config.mcpServers.solum.url}/>
    <Disclosure title={t('MCP Connection Config')}>
      <CopyText text={JSON.stringify(config,null,2)}/>
    </Disclosure>
  </div>
}

function McpServerCheckCard({defaultUrl}:{defaultUrl:string}) {
  const api = useApi()
  const {t,locale} = useI18n()
  const [url,setUrl] = useState('')
  const [busy,setBusy] = useState(false)
  const [check,setCheck] = useState<McpServerCheck>()
  const [error,setError] = useState('')
  async function submit(event:FormEvent) {
    event.preventDefault()
    const address = url.trim()
    if (!address) return
    setBusy(true); setError(''); setCheck(undefined)
    try { setCheck((await api.checkMcp(address)).check) }
    catch (failure) { setError(errorMessage(failure)) }
    finally { setBusy(false) }
  }
  const capabilities = check?.capabilities ? Object.keys(check.capabilities).filter(key=>check.capabilities![key]) : []
  return <article className="card space-y-3">
    <div className="flex items-center gap-2 flex-wrap">
      <Plug className="text-accent"/><h3>{t('Check an MCP server')}</h3>
      {check && <span className="ml-auto"><StatusPill tone={check.ok?'success':'destructive'}>{t(check.ok?'Connected':'Unreachable')}</StatusPill></span>}
    </div>
    <p className="muted">{t('Sends only the MCP handshake to the endpoint. No tool is called and nothing is stored.')}</p>
    <form className="flex gap-2" onSubmit={submit}>
      <input className="field" required aria-label={t('MCP server URL')} placeholder={defaultUrl} value={url} disabled={busy} onChange={e=>setUrl(e.target.value)}/>
      <button className="btn" disabled={busy||!url.trim()}>{t(busy?'Checking…':'Check connection')}</button>
    </form>
    {error && <p role="alert">{error}</p>}
    {check && (check.ok ? <div role="status" className="space-y-2">
      <McpAnswer check={{...check,capabilities}}/>
      <Disclosure title={t('Tools: {count}',{count:check.tools?.length??0})}>
        {check.tools?.length ? <ul className="space-y-1">
          {check.tools.map(tool=><li key={tool.name}><strong>{tool.name}</strong>{tool.description && <span className="muted"> — {tool.description}</span>}</li>)}
        </ul> : <p className="muted">{t('The server lists no tools.')}</p>}
        {check.toolsTruncated && <p className="muted">{t('The server lists more tools than are shown.')}</p>}
      </Disclosure>
    </div> : <p role="alert">{check.error ? errorText(check.error,check.errorText,locale) : t('Could not reach the server.')}</p>)}
  </article>
}

function ExternalAgents({data,refresh}:ViewProps) {
  const {t,locale}=useI18n(), managed=usesManagedDaemon(), {agentServices}=data
  return (
      <section className="space-y-3">
        <h2>{t('External Agents')}</h2>
        {data.settings.connections.mcpServerEnabled && data.settings.privacy.gateStrictness!=='strict' && <p className="muted">{t('An agent over MCP that wants to add a record, run a job or change how Solum looks waits for your yes now, also one that did so without a question before. The question is here, in Security and in the notices, for an hour, or for as long as you choose in Settings under Privacy & Security.')}</p>}
        <AgentAsks data={data} refresh={refresh}/>
        <LocalAgents enabled={data.settings.connections.mcpServerEnabled} refresh={refresh} workspaceKey={data.workspaceKey}/>
        {managed&&<p className="muted">{t('The address of Solum on this computer is for the app alone. An agent comes in here only when you have added it above.')}</p>}
        <div className="grid md:grid-cols-2 gap-4 items-start">
          {!managed&&<McpServerCheckCard defaultUrl={endpoint+'/mcp'}/>}
          {agentServices.map(service=><article className="card space-y-3" key={service.id}>
            <div className="flex items-center gap-2 flex-wrap">
              <Plug className="text-accent"/><h3>{service.name}</h3>
              <span className="ml-auto"><StatusPill tone={service.connected?'success':'neutral'}>{t(service.status==='seen-recently'?'Checks in':service.status==='seen-before'?'No check-in lately':service.status==='not-seen'?'No check-in yet':service.status==='inbox-closed'?'Cannot come in now':service.status==='no-token'?'No good token':service.status==='not-registered'?'Not connected':service.status==='unavailable'?'Not available yet':service.connected?'Connected':'Disconnected')}</StatusPill></span>
            </div>
            <p>{said(service.description,NOTE_TEXTS,locale)}</p>
            {!managed&&service.id==='grok-bot'&&!service.route?<AgentBridgeConfig data={data} refresh={refresh}/>:<p className="muted">{said(service.configHint,NOTE_TEXTS,locale)}</p>}
            {!managed&&service.id==='generic-mcp'&&service.route==='scoped-inbox'&&<Disclosure title={t('MCP Connection Config')}><AgentBridgeConfig data={data} refresh={refresh}/></Disclosure>}
          </article>)}
        </div>
        <p className="muted">{t('Use Connect another agent in the inbox below to register your own HTTPS or MCP agent. Its token gives access only to its own tasks; a token alone does not mean the agent has connected.')}</p>
        <AgentInbox flag={data.settings.privacy.flagSuspiciousDirectives}/>
      </section>
  )
}

interface Entry {
  id:string
  name:string
  description:string
  icon:LucideIcon
  keywords?:string
  summary?:ConnectionSummary
}
const CONTACTS = ['contacts'] as const, MAIL = [] as const
const normalize = (text:string)=>text.normalize('NFKC').toLocaleLowerCase().trim()

type CatalogProps = ViewProps & { openModels?: () => void }

export function ConnectionsView(props:CatalogProps) {
  return <ConnectionDirectory key={props.data.workspaceKey} {...props}/>
}

function ConnectionDirectory({data,refresh,openModels}:CatalogProps) {
  const {t,locale}=useI18n()
  const {appleApps}=useComputer(), managed=usesManagedDaemon()
  const [query,setQuery]=useState(''), [detail,setDetail]=useState(''), [channelId,setChannel]=useState('')
  const [memoryCount,setMemoryCount]=useState(0), [memoryMatches,setMemoryMatches]=useState(0)
  const {summaries,servers}=useConnectionSummaries(!detail,appleApps,managed)
  const wanted=useSyncExternalStore(openedConnection.watch,openedConnection.current)
  const backButton=useRef<HTMLButtonElement>(null), opener=useRef<HTMLButtonElement|null>(null)
  useEffect(()=>{
    if(!wanted)return
    if(wanted.source==='memory'){
      opener.current=null
      setQuery('');setDetail('');setChannel('')
    }else if(wanted.source==='google'||wanted.source==='calendar'||wanted.source==='mcp'){
      setDetail(wanted.source==='mcp'?'server:'+wanted.account:wanted.source)
    }else if(data.channels.some(channel=>channel.id===wanted.source)){
      setQuery('');setDetail('');setChannel(wanted.source)
    }
  },[wanted,data.channels])
  useEffect(()=>{
    if(detail)backButton.current?.focus()
    else opener.current?.focus()
  },[detail])

  const entry=(id:string,name:MessageKey,description:MessageKey,icon:LucideIcon,keywords?:string):Entry=>({
    id,name:t(name),description:t(description),icon,keywords,summary:summaries[id],
  })
  const groups:{name:MessageKey;entries:Entry[]}[]=[
    {name:'Calendar and tasks',entries:[entry('calendar','Calendar','Read appointments and reminders, and choose where to save changes.',CalendarDays,'calendar calendars reminders 일정 달력 캘린더 カレンダー リマインダー CalDAV ICS Google Calendar Apple Calendar')]},
    {name:'Work',entries:[entry('google','Google Workspace','Choose which Google accounts and apps Solum can use.',Grid2X2,'Gmail Drive Docs Sheets Slides Forms Google Tasks')]},
    ...(appleApps?[
      {name:'On this Mac' as const,entries:[
        entry('contacts','Apple Contacts','Look up names, addresses and phone numbers on this Mac.',ContactRound),
        entry('location','Location','Use this Mac’s location when you ask for it.',MapPin),
      ]},
      {name:'Mail and messages' as const,entries:[entry('mail','Apple Mail','Search selected mailboxes and prepare drafts in Mail.',Mail)]},
      {name:'Files and notes' as const,entries:[entry('notes','Apple Notes','Find and import notes from the folders you choose.',NotebookText)]},
    ]:[]),
    {name:'Your AI programs',entries:[
      entry('models','Models','Install and manage AI programs on this computer.',Monitor,data.models.filter(model=>model.kind==='cli'&&!model.account).map(model=>model.name).join(' ')),
    ]},
    {name:'Tools for developers',entries:[
      ...servers.map((server):Entry=>({id:'server:'+server.id,name:server.name,description:t('Choose which tools your AI can use from this service.'),icon:Wrench,summary:serverSummary(server)})),
      entry('mcp','Tools for the chat','Add a service and choose which tools your AI can use.',Plug),
      entry('extensions','Extensions','Choose skills and tools for your AI programs.',Blocks),
      entry('plugins','App plugins','Add importers, exporters and other features to Solum.',Folder),
    ]},
    {name:'Settings',entries:[
      entry('agents','External Agents','Choose which agents can ask Solum for work.',Network),
      entry('devices','Paired devices','Connect a phone or another computer to this workspace.',Smartphone),
    ]},
  ]
  const text=normalize(query)
  const matches=(...parts:string[])=>parts.some(part=>normalize(part).includes(text))
  const connected=memoryCount+Object.values(summaries).filter(state=>state.connected).length+servers.filter(server=>serverSummary(server).connected).length+
    data.channels.filter(channel=>channel.available && channel.configured && channel.enabled && !channel.problem).length
  const groupMatches=(group:typeof groups[number])=>group.entries.filter(item=>matches(t(group.name),item.name,item.description,item.keywords??''))
  const channelMatches=(channel:ViewProps['data']['channels'][number])=>matches(channel.name,channel.protocol,t('Messaging Channels'))
  const summaryFor=(item:Entry):ConnectionSummary|undefined=>item.summary??(
    ['calendar','google','notes','contacts','mail','location'].includes(item.id)?{connected:false,label:item.id==='google'&&!managed?'Unavailable':'Unknown'}:undefined)
  const openEntry=(item:Entry,button:HTMLButtonElement)=>{
    opener.current=button
    setDetail(item.id)
  }
  return <div className="page">
    <div hidden={!!detail}><div className="space-y-6">
      <div className="flex items-center gap-3 flex-wrap">
        <label className="flex items-center gap-2 flex-1"><Search aria-hidden="true" className="shrink-0 text-accent"/><input className="field w-full" type="search" value={query} onChange={event=>setQuery(event.target.value)} aria-label={t('Search connections')} placeholder={t('Search connections')}/></label>
        <span className="muted" role="status">{t('{count} connected',{count:connected})}</span>
      </div>
      {groups.filter(group=>group.name!=='Tools for developers'&&group.name!=='Settings').map(renderGroup)}
      <section hidden={!data.channels.some(channelMatches)} className="space-y-3"><h2>{t('Messaging Channels')}</h2>
        <div className="grid md:grid-cols-2 gap-3 items-start">{data.channels.map(channel=><div key={channel.id} hidden={!channelMatches(channel)}>
          <ChannelCard channel={channel} data={data} refresh={refresh} expanded={channelId===channel.id} onExpand={on=>setChannel(on?channel.id:'')}/>
        </div>)}</div>
      </section>
      <RegisteredMemoryCatalog memoryStatuses={data.memoryStatuses} activeMemorySystem={data.activeMemorySystem} {...{refresh,query,onConnectedCount:setMemoryCount,onMatchCount:setMemoryMatches}}/>
      {groups.filter(group=>group.name==='Tools for developers'||group.name==='Settings').map(renderGroup)}
      {!!text&&!memoryMatches&&!groups.some(group=>groupMatches(group).length)&&!data.channels.some(channelMatches)&&<p role="status">{t('No matching connections')}</p>}
    </div></div>
    {detail&&<>
      <button type="button" className="btn justify-self-start" ref={backButton} onClick={()=>setDetail('')}><ArrowLeft aria-hidden="true"/>{t('Connections')}</button>
      {detail==='models'&&<section className="space-y-3">
        <h2>{t('Models')}</h2>
        <AiProgramsPanel data={data} refresh={refresh} showLocalInventory/>
        {openModels && <button type="button" className="btn" onClick={openModels}>{t('Model settings')}</button>}
      </section>}
      {detail==='calendar'&&<CalendarAccounts workspaceKey={data.workspaceKey}/>}
      {detail==='google'&&<GoogleAccountsPanel workspaceKey={data.workspaceKey} managed={managed} inline/>}
      {detail==='notes'&&appleApps&&<AppleNotes refresh={refresh}/>}
      {detail==='contacts'&&appleApps&&<><AppleContacts/><Disclosure title={t('Permissions')}><AppleConnections services={CONTACTS}/></Disclosure></>}
      {detail==='mail'&&appleApps&&<><AppleMail flag={data.settings.privacy.flagSuspiciousDirectives}/><Disclosure title={t('Permissions')}><AppleConnections services={MAIL} mail/></Disclosure></>}
      {detail==='location'&&appleApps&&<AppleLocation/>}
      {detail==='extensions'&&<ExtensionsSection/>}
      {(detail==='mcp'||detail.startsWith('server:'))&&<McpServersSection key={detail} serverId={detail.startsWith('server:')?detail.slice(7):undefined}/>}
      {detail==='plugins'&&<AppPluginsSection refresh={refresh} records={data.records} flag={data.settings.privacy.flagSuspiciousDirectives}/>}
      {detail==='agents'&&<ExternalAgents data={data} refresh={refresh}/>}
      {detail==='devices'&&<PairedDevices/>}
    </>}
  </div>

  function renderGroup(group:typeof groups[number]){
    const entries=groupMatches(group)
    if(!entries.length)return null
    return <section className="space-y-3" key={group.name}><h2>{t(group.name)}</h2>
      <div className="grid md:grid-cols-2 gap-3 items-start">{entries.map(item=>{
        const Icon=item.icon, status=summaryFor(item)
        return <article key={item.id} aria-label={item.name}>
          <button className="card w-full flex items-start gap-3 text-start" type="button" aria-label={item.name} onClick={event=>openEntry(item,event.currentTarget)}>
            <Icon className="shrink-0 text-accent" aria-hidden="true"/><span className="min-w-0 flex-1 space-y-1">
              <strong className="block break-words">{item.name}</strong><span className="muted block">{item.description}</span>
              {status&&<span className="block"><StatusPill tone={status.label==='Connected'?'success':['Sign-in needed','Needs a look','Not allowed','Did not answer'].includes(status.label)?'warning':'neutral'}>{t(status.label==='Not connected'?'Connect':status.label)}</StatusPill></span>}
              {status?.permission&&<span className="muted block">{t(status.permission)}</span>}
              {status?.lastRead&&<span className="muted block">{t('Last read {time}',{time:stamp(status.lastRead,locale)})}</span>}
            </span><ChevronRight aria-hidden="true" className="shrink-0"/>
          </button>
        </article>
      })}</div>
    </section>
  }
}
