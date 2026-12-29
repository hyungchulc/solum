import { useState, type FormEvent } from 'react'
import { Monitor, Plug } from 'lucide-react'
import { type Bootstrap, type ExternalAgentConnection, type McpServerCheck } from '../api'
import { useApi } from '../workspace'
import { useI18n } from '../i18n'
import { errorText, said } from '../i18n/said'
import { NOTE_TEXTS } from '../../../../packages/core/src/texts'
import { ChannelCard } from './ChannelCard'
import { RepriseImport } from './RepriseImport'
import { CopyText, Disclosure, EmptyState, StatusPill, Toggle, errorMessage, stamp, useAction, type ViewProps } from './ui'

function GrokConfig({config}:{config:Bootstrap['grokBotMcpConfig']}) {
  const {t} = useI18n()
  const [bridge,setBridge] = useState(false)
  const server = config.mcpServers.solum
  const endpoint = new URL(server.url)
  const localPort = endpoint.port
  if (bridge) endpoint.port = '47822'
  const url = endpoint.href
  const client = bridge ? {mcpServers:{solum:{...server,url}}} : config

  return <div className="space-y-3">
    <div className="flex items-center justify-between gap-2 border-t pt-3">
      {t('Tailscale SSH VM Bridge')}
      <Toggle label={t('Tailscale SSH VM Bridge')} checked={bridge} onChange={setBridge}/>
    </div>
    {bridge && <>
      <p className="muted">{t('Run this on the VM with your Solum host’s Tailscale SSH address. Keep the tunnel open while Grok Bot uses it.')}</p>
      <CopyText text={'ssh -N -L 127.0.0.1:47822:127.0.0.1:'+localPort+' user@solum-host'}/>
    </>}
    <p className="muted">{t(bridge?'Forwarded MCP URL on the VM':'Local MCP URL')}</p>
    <CopyText text={url}/>
    <Disclosure title={t('MCP Connection Config')}>
      <CopyText text={JSON.stringify(client,null,2)}/>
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
    const endpoint = url.trim()
    if (!endpoint) return
    setBusy(true); setError(''); setCheck(undefined)
    try { setCheck((await api.checkMcp(endpoint)).check) }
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
    {check && <CheckResult check={check}/>}
  </article>
}

/** What the read-only handshake saw of one server: who answered, how fast and what it offers. */
function CheckResult({check,checkedAt}:{check:McpServerCheck;checkedAt?:string}) {
  const {t,locale} = useI18n()
  const capabilities = check.capabilities ? Object.keys(check.capabilities).filter(key=>check.capabilities![key]) : []
  return check.ok ? <div role="status" className="space-y-2">
    <p className="muted">
      {check.server?.name && t('Server: {name}',{name:check.server.name+(check.server.version?' '+check.server.version:'')})}
      {check.protocolVersion && ((check.server?.name?' · ':'')+t('Protocol: {version}',{version:check.protocolVersion}))}
      {(check.server?.name||check.protocolVersion?' · ':'')+t('Latency: {ms} ms',{ms:check.latencyMs})}
      {checkedAt && ((check.server?.name||check.protocolVersion?' · ':'')+t('Checked {when}',{when:stamp(checkedAt,locale)}))}
    </p>
    {!!capabilities.length && <p className="muted">{t('Capabilities: {names}',{names:capabilities.join(', ')})}</p>}
    <Disclosure title={t('Tools: {count}',{count:check.tools?.length??0})}>
      {check.tools?.length ? <ul className="space-y-1">
        {check.tools.map(tool=><li key={tool.name}><strong>{tool.name}</strong>{tool.description && <span className="muted"> — {tool.description}</span>}</li>)}
      </ul> : <p className="muted">{t('The server lists no tools.')}</p>}
      {check.toolsTruncated && <p className="muted">{t('The server lists more tools than are shown.')}</p>}
    </Disclosure>
  </div> : <p role="alert">{check.error ? errorText(check.error,check.errorText,locale) : t('Could not reach the server.')}</p>
}

/** An example address only: the forwarded port of the Tailscale SSH bridge in `GrokConfig`. */
const EXAMPLE_AGENT_URL = 'http://127.0.0.1:47822/mcp'

/** External MCP agent services that the user connected. Only the address and the last read-only check are kept. */
function SavedAgentServices({agents,refresh}:{agents:ExternalAgentConnection[];refresh:ViewProps['refresh']}) {
  const api = useApi()
  const {t} = useI18n()
  const [name,setName] = useState(''), [url,setUrl] = useState('')
  const {busy,error,run} = useAction(refresh)
  function add(event:FormEvent) {
    event.preventDefault()
    const service = name.trim(), endpoint = url.trim()
    if (!service || !endpoint) return
    void run('add',async()=>{
      const {agent} = await api.addExternalAgent(service,endpoint)
      setName(''); setUrl('')
      // Checked at once, so a new service never claims a state it does not have.
      await api.checkExternalAgent(agent.id).catch(()=>undefined)
    })
  }
  return <article className="card space-y-3">
    <div className="flex items-center gap-2 flex-wrap"><Plug className="text-accent"/><h3>{t('Connected agent services')}</h3></div>
    <p className="muted">{t('Add an external agent service by the address of its MCP server. Solum only runs the read-only handshake: no tool is called and nothing of your workspace is sent. The address is kept in One DB without any password.')}</p>
    <form className="flex gap-2 flex-wrap" onSubmit={add}>
      <input className="field" required aria-label={t('Agent service name')} placeholder={t('Name')} value={name} disabled={!!busy} onChange={e=>setName(e.target.value)}/>
      <input className="field" required aria-label={t('Agent service MCP URL')} placeholder={EXAMPLE_AGENT_URL} value={url} disabled={!!busy} onChange={e=>setUrl(e.target.value)}/>
      <button className="btn" disabled={!!busy||!name.trim()||!url.trim()}>{t(busy==='add'?'Adding…':'Add service')}</button>
    </form>
    {error && <p role="alert">{error}</p>}
    {!agents.length ? <p className="muted">{t('No external agent service is connected yet.')}</p> :
      <ul className="space-y-2">{agents.map(agent=><li key={agent.id} className="rounded-lg p-3 bg-canvas space-y-2">
        <div className="flex items-center gap-2 flex-wrap">
          <strong>{agent.name}</strong>
          <StatusPill tone={!agent.check?'neutral':agent.check.ok?'success':'destructive'}>{t(!agent.check?'Not checked':agent.check.ok?'Connected':'Unreachable')}</StatusPill>
          <span className="ml-auto flex gap-2">
            <button className="btn" disabled={!!busy} onClick={()=>void run('check-'+agent.id,()=>api.checkExternalAgent(agent.id))}>{t(busy==='check-'+agent.id?'Checking…':'Check')}</button>
            <button className="btn" disabled={!!busy} onClick={()=>void run('remove-'+agent.id,()=>api.removeExternalAgent(agent.id))}>{t('Remove')}</button>
          </span>
        </div>
        <p className="muted break-all">{agent.endpoint}</p>
        {agent.check && <CheckResult check={agent.check} checkedAt={agent.check.checkedAt}/>}
      </li>)}</ul>}
  </article>
}

export function ConnectionsView({data,refresh}:ViewProps) {
  const {repriseStatus,agentServices,channels,grokBotMcpConfig,externalAgents} = data
  const {t,locale} = useI18n()
  return <>
    <div className="page">
      <section className="space-y-3">
        <h2>{t('Installed Models')}</h2>
        <div className="card divide-y">
          {data.models.map(model=><article key={model.id} className="flex items-center gap-4 py-3 first:pt-0 last:pb-0">
            <div className="icon-well !size-8 !mb-0"><Monitor/></div>
            <div className="min-w-0 flex-1"><h3>{model.name}</h3><p className="muted mt-1">{said(model.note,NOTE_TEXTS,locale)}</p></div>
            <StatusPill tone={model.available?'success':'neutral'}>{t(model.available?'Available':'Unavailable')}</StatusPill>
          </article>)}
          {!data.models.length&&<EmptyState icon={<Monitor/>} title={t('No models detected')} description={t('Open Setup to review your model configuration.')}/>}
        </div>
      </section>
      <section className="space-y-3">
        <h2>{t('Messaging Channels')}</h2>
        <div className="grid md:grid-cols-2 gap-4 items-start">
          {channels.map(channel=><ChannelCard key={channel.id} channel={channel} data={data} refresh={refresh}/>)}
        </div>
      </section>
      <section className="space-y-3">
        <h2>{t('External Agents')}</h2>
        <div className="grid md:grid-cols-2 gap-4 items-start">
          <McpServerCheckCard defaultUrl={grokBotMcpConfig.mcpServers.solum.url}/>
          <SavedAgentServices agents={externalAgents} refresh={refresh}/>
          {agentServices.map(service=><article className="card space-y-3" key={service.id}>
            <div className="flex items-center gap-2 flex-wrap">
              <Plug className="text-accent"/><h3>{service.name}</h3>
              {service.id==='pickle' && service.provenanceRequired && <span className="chip good">{t('Provenance-Gated')}</span>}
              <span className="ml-auto"><StatusPill tone={service.connected?'success':'neutral'}>{t(service.connected?'Connected':'Disconnected')}</StatusPill></span>
            </div>
            <p>{said(service.description,NOTE_TEXTS,locale)}</p>
            {service.id==='grok-bot' ? <GrokConfig config={grokBotMcpConfig}/> : <p className="muted">{said(service.configHint,NOTE_TEXTS,locale)}</p>}
          </article>)}
        </div>
      </section>
      <RepriseImport status={repriseStatus} refresh={refresh}/>
    </div>
  </>
}
