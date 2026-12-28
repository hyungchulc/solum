import { useState } from 'react'
import { ArrowUpFromLine, ExternalLink, Monitor, Plug, Send } from 'lucide-react'
import { api, type Bootstrap, type RepriseMigrationReport } from '../api'
import { CopyText, Toggle, useAction, type ViewProps } from './ui'

function GrokConfig({config}:{config:Bootstrap['grokBotMcpConfig']}) {
  const [bridge,setBridge] = useState(false)
  const server = config.mcpServers.solum
  const endpoint = new URL(server.url)
  const localPort = endpoint.port
  if (bridge) endpoint.port = '47822'
  const url = endpoint.href
  const client = bridge ? {mcpServers:{solum:{...server,url}}} : config

  return <div className="space-y-3">
    <div className="flex items-center justify-between gap-2 border-t pt-3">
      Tailscale SSH VM Bridge
      <Toggle label="Tailscale SSH VM Bridge" checked={bridge} onChange={setBridge}/>
    </div>
    {bridge && <>
      <p className="muted">Run this on the VM with your Solum host’s Tailscale SSH address. Keep the tunnel open while Grok Bot uses it.</p>
      <CopyText text={'ssh -N -L 127.0.0.1:47822:127.0.0.1:'+localPort+' user@solum-host'}/>
    </>}
    <p className="muted">{bridge?'Forwarded MCP URL on the VM':'Local MCP URL'}</p>
    <CopyText text={url}/>
    <details><summary className="mb-2 text-[13px] font-medium">MCP client configuration</summary>
      <CopyText text={JSON.stringify(client,null,2)}/>
    </details>
  </div>
}

export function ConnectionsView({data,refresh}:ViewProps) {
  const {repriseStatus,agentServices,channels,grokBotMcpConfig} = data
  const [path,setPath] = useState('')
  const [report,setReport] = useState<RepriseMigrationReport>()
  const {busy,error,run} = useAction(refresh)

  function migrate(sample:boolean) {
    void run(sample?'sample':'import',async()=>{
      setReport(undefined)
      const sampleJsonl = JSON.stringify({
        app_name:'Notes', window_title:'Sample Reprise capture',
        captured_at:new Date().toISOString(), ocr_text:'Project Orion · Review the launch checklist on Thursday.',
      })
      setReport(await api.importReprise(sample?{sampleJsonl}:{sourcePath:path.trim()}))
    })
  }

  return <>
    <header className="topbar"><h1>Connections</h1></header>
    <div className="page">
      <section className="card space-y-4">
        <div className="flex gap-2 items-center flex-wrap">
          <Monitor className="text-teal-700"/><h2>Reprise Absorption</h2>
          <span className="ml-auto">Capture</span>
          <Toggle checked={repriseStatus.enabled} label="Reprise capture" disabled={!!busy}
            onChange={enabled=>run('capture',()=>api.capture(enabled))}/>
        </div>
        <p className="muted">{repriseStatus.note}</p>
        <form className="flex gap-2" onSubmit={e=>{e.preventDefault(); migrate(false)}}>
          <input className="field" required aria-label="Reprise export path" value={path} onChange={e=>setPath(e.target.value)}
            placeholder="Absolute path to a Reprise SQLite or JSONL export"/>
          <button className="btn primary" disabled={!!busy||!path.trim()}><ArrowUpFromLine/>{busy==='import'?'Importing…':'Import'}</button>
        </form>
        <div className="flex gap-3 flex-wrap items-center">
          <button className="btn" disabled={!!busy} onClick={()=>migrate(true)}>{busy==='sample'?'Importing…':'Try Sample Reprise Migration'}</button>
          <span className="muted">Adds a sample capture to One DB and active memory, subject to exclusions.</span>
        </div>
        {error && <p role="alert">{error}</p>}
        {report && <div role="status" className="rounded-lg p-3 bg-stone-50">
          {report.scanned} scanned · {report.imported} imported · {report.updated??0} updated · {report.filteredByExcludeApps} excluded · {report.indexedInMemory} indexed in memory
          {report.errors.map((message,i)=><p role="alert" key={i}>{message}</p>)}
        </div>}
      </section>
      <section className="space-y-3">
        <h2>Agent Services</h2>
        <div className="grid md:grid-cols-2 gap-4 items-start">
          {agentServices.map(service=><article className="card space-y-3" key={service.id}>
            <div className="flex items-center gap-2 flex-wrap">
              <Plug className="text-teal-700"/><h3>{service.name}</h3>
              {service.id==='pickle' && service.provenanceRequired && <span className="chip good">Provenance-Gated</span>}
              <span className={'chip ml-auto '+(service.connected?'good':'')}>{service.connected?'Connected':'Disconnected'}</span>
            </div>
            <p>{service.description}</p>
            {service.id==='grok-bot' ? <GrokConfig config={grokBotMcpConfig}/> : <p className="muted">{service.configHint}</p>}
          </article>)}
        </div>
      </section>
      <section className="space-y-3">
        <h2>Channel Adapters</h2>
        <div className="grid md:grid-cols-2 gap-4">
          {channels.map(channel=><article className="card space-y-2" key={channel.id}>
            <div className="flex items-center gap-2 flex-wrap">
              <Send className="text-teal-700"/><h3>{channel.name}</h3>
              <span className={'chip ml-auto '+(channel.enabled?'good':'')}>{channel.configured?channel.enabled?'Enabled':'Disabled':'Not configured'}</span>
            </div>
            <a className="inline-flex items-center gap-1 text-teal-800 hover:underline" href={channel.docsUrl} target="_blank" rel="noreferrer">{channel.protocol}<ExternalLink/></a>
            <p>{channel.statusNote}</p>
            <p className="muted">Required fields · {channel.requiredConfig.join(', ')}</p>
          </article>)}
        </div>
      </section>
    </div>
  </>
}
