import { isLanguageModel } from '../modelChoice'
import { GoogleAccountsPanel } from './GoogleAccountsPanel'
import { useState, type FormEvent } from 'react'
import { Monitor, Plug } from 'lucide-react'
import { endpoint, type CalendarAccountInfo, type McpServerCheck } from '../api'
import { openedConnection } from '../openedConnection'
import { usesManagedDaemon } from '../daemonConnection'
import { useApi } from '../workspace'
import { useComputer } from '../computer'
import { useI18n } from '../i18n'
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
import { RegisteredMemoryCatalog } from './RegisteredMemoryCatalog'
import { CopyText, Disclosure, EmptyState, StatusPill, Toggle, errorMessage, stamp, useAction, type ViewProps } from './ui'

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

export function ConnectionsView({data,refresh}:ViewProps) {
  const {agentServices,channels} = data
  const {t,locale} = useI18n(), api = useApi()
  // Extensions can add a server to the chat or take one out, and then that list is read again.
  const [chat,setChat] = useState(0)
  const managed=usesManagedDaemon(), {appleApps}=useComputer()
  const installedModels=data.models.filter(model=>!model.account&&isLanguageModel(model,data.settings.memory?.embeddingModel)&&(model.installed??model.available))
  const [mac,setMac] = useState<CalendarAccountInfo>()
  const openCalendars = async()=>{ const {account} = await api.addCalendar({kind:'mac'});setMac(account);openedConnection.set({source:'calendar',account:account.id}) }
  return <>
    <div className="page">
      <section className="space-y-3">
        <h2>{t('Installed Models')}</h2>
        <div className="card divide-y">
          {installedModels.map(model=><article key={model.id} className="flex items-center gap-4 py-3">
            <div className="icon-well !size-8 !mb-0"><Monitor/></div>
            <div className="min-w-0 flex-1"><h3>{model.name}</h3><p className="muted mt-1">{said(model.note,NOTE_TEXTS,locale)}</p></div>
            <StatusPill tone={model.available?'success':'neutral'}>{t(model.available?'Available':'Unavailable')}</StatusPill>
          </article>)}
          {!installedModels.length&&<EmptyState icon={<Monitor/>} title={t('No models detected')} description={t('Open Settings, Models to review your model configuration.')}/>}
        </div>
      </section>
      <section className="space-y-3">
        <h2>{t('Messaging Channels')}</h2>
        <div className="grid md:grid-cols-2 gap-4 items-start">
          {channels.map(channel=><ChannelCard key={channel.id} channel={channel} data={data} refresh={refresh}/>)}
        </div>
      </section>
      <CalendarAccounts made={mac}/>
      <GoogleAccountsPanel key={data.workspaceKey} workspaceKey={data.workspaceKey} managed={managed}/>
      <RegisteredMemoryCatalog memoryStatuses={data.memoryStatuses} activeMemorySystem={data.activeMemorySystem}/>
      {!appleApps?<section className="space-y-3"><h2>{t('Apple apps')}</h2><p className="muted">{t('Solum can use Notes, Contacts and Mail of Apple only on a Mac.')}</p></section>:<>
      <AppleConnections openCalendars={openCalendars}/>
      <AppleNotes key={'notes'+data.workspaceKey} refresh={refresh}/>
      <AppleContacts key={'contacts'+data.workspaceKey}/>
      <AppleMail key={'mail'+data.workspaceKey} flag={data.settings.privacy.flagSuspiciousDirectives}/>
      <AppleLocation key={'location'+data.workspaceKey}/>
      </>}
      <ExtensionsSection chatChanged={()=>setChat(now=>now+1)}/>
      <McpServersSection key={chat}/>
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
      <PairedDevices/>
      <AppPluginsSection refresh={refresh} records={data.records} flag={data.settings.privacy.flagSuspiciousDirectives}/>
    </div>
  </>
}
