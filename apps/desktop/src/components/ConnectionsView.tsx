import { useState, type FormEvent } from 'react'
import { ArrowUpFromLine, Monitor, Plug } from 'lucide-react'
import { type Bootstrap, type McpServerCheck, type RepriseMigrationReport } from '../api'
import { useApi } from '../workspace'
import { useI18n } from '../i18n'
import { errorText, said } from '../i18n/said'
import { NOTE_TEXTS } from '../../../../packages/core/src/texts'
import { ChannelCard } from './ChannelCard'
import { CopyText, Disclosure, EmptyState, StatusPill, Toggle, errorMessage, useAction, type ViewProps } from './ui'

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
    {check && (check.ok ? <div role="status" className="space-y-2">
      <p className="muted">
        {check.server?.name && t('Server: {name}',{name:check.server.name+(check.server.version?' '+check.server.version:'')})}
        {check.protocolVersion && ((check.server?.name?' · ':'')+t('Protocol: {version}',{version:check.protocolVersion}))}
        {(check.server?.name||check.protocolVersion?' · ':'')+t('Latency: {ms} ms',{ms:check.latencyMs})}
      </p>
      {!!capabilities.length && <p className="muted">{t('Capabilities: {names}',{names:capabilities.join(', ')})}</p>}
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
  const api = useApi()
  const {repriseStatus,agentServices,channels,grokBotMcpConfig} = data
  const {t,locale} = useI18n()
  const [path,setPath] = useState(''), [recoveryKey,setRecoveryKey] = useState('')
  const [report,setReport] = useState<RepriseMigrationReport>()
  const {busy,error,run} = useAction(refresh)

  function migrate(sample:boolean) {
    void run(sample?'sample':'import',async()=>{
      setReport(undefined)
      // It is not kept any longer than the request, also when the import fails.
      const key = sample ? '' : recoveryKey.trim()
      if(!sample) setRecoveryKey('')
      const sampleJsonl = JSON.stringify({
        app_name:'Notes', window_title:'Sample Reprise capture',
        captured_at:new Date().toISOString(), ocr_text:'Project Orion · Review the launch checklist on Thursday.',
      })
      setReport(await api.importReprise(sample?{sampleJsonl}:{sourcePath:path.trim(),...(key&&{recoveryKey:key})}))
    })
  }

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
      <section className="card space-y-4">
        <div className="flex gap-2 items-center flex-wrap">
          <Monitor className="text-accent"/><h2>{t('Reprise Import')}</h2>
          <span className="ml-auto">{t('Capture')}</span>
          <Toggle checked={repriseStatus.enabled} label={t('Reprise capture')} disabled={!!busy}
            onChange={enabled=>run('capture',()=>api.capture(enabled))}/>
        </div>
        <p className="muted">{said(repriseStatus.note,NOTE_TEXTS,locale)}</p>
        <form className="space-y-2" onSubmit={e=>{e.preventDefault(); migrate(false)}}>
          <div className="flex gap-2"><input className="field" required aria-label={t('Reprise export path')} value={path} onChange={e=>setPath(e.target.value)}
            placeholder={t('Path of the Reprise folder, a SQLite database or a JSONL export')}/>
          <button className="btn primary" disabled={!!busy||!path.trim()}><ArrowUpFromLine/>{t(busy==='import'?'Importing…':'Import')}</button></div>
          <label className="block space-y-1"><span>{t('Recovery key, if the library is encrypted')}</span>
            <input className="field" type="password" autoComplete="off" spellCheck={false} value={recoveryKey} disabled={!!busy} onChange={e=>setRecoveryKey(e.target.value)} placeholder="R1-…"/></label>
          <p className="muted">{t('Reprise 0.6 and later encrypt the library. Its recovery key is in the settings of Reprise, under Privacy. Quit Reprise first. Solum uses the key for this import only and does not store it. While it reads, a copy without encryption lies in your workspace, which only your account can open. It is removed afterwards.')}</p>
        </form>
        <div className="flex gap-3 flex-wrap items-center">
          <button className="btn" disabled={!!busy} onClick={()=>migrate(true)}>{t(busy==='sample'?'Importing…':'Try Sample Reprise Migration')}</button>
          <span className="muted">{t('Adds a sample capture to One DB and active memory, subject to exclusions.')}</span>
        </div>
        {error && <p role="alert">{error}</p>}
        {report && <div role="status" className="rounded-lg p-3 bg-canvas">
          {([['Scanned',report.scanned],['Imported',report.imported],['Updated',report.updated??0],['Excluded',report.filteredByExcludeApps],...(report.tooOld?[['Too old',report.tooOld] as const]:[]),['Added to memory',report.indexedInMemory]] as const).map(([label,count])=>t(label)+': '+count).join(' · ')}
          {report.errors.map((message,i)=><p role="alert" key={i}>{message}</p>)}
        </div>}
      </section>
    </div>
  </>
}
