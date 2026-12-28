import { useState } from 'react'
import { ArrowUpFromLine, ExternalLink, Monitor, Plug, Send } from 'lucide-react'
import { api, type Bootstrap, type RepriseMigrationReport } from '../api'
import { useI18n } from '../i18n'
import { CopyText, Disclosure, EmptyState, StatusPill, Toggle, useAction, type ViewProps } from './ui'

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

export function ConnectionsView({data,refresh}:ViewProps) {
  const {repriseStatus,agentServices,channels,grokBotMcpConfig} = data
  const {t} = useI18n()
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
    <div className="page">
      <section className="space-y-3">
        <h2>{t('Installed Models')}</h2>
        <div className="card divide-y">
          {data.models.map(model=><article key={model.id} className="flex items-center gap-4 py-3 first:pt-0 last:pb-0">
            <div className="icon-well !size-8 !mb-0"><Monitor/></div>
            <div className="min-w-0 flex-1"><h3>{model.name}</h3><p className="muted mt-1">{model.note}</p></div>
            <StatusPill tone={model.available?'success':'neutral'}>{t(model.available?'Available':'Unavailable')}</StatusPill>
          </article>)}
          {!data.models.length&&<EmptyState icon={<Monitor/>} title={t('No models detected')} description={t('Open Setup to review your model configuration.')}/>}
        </div>
      </section>
      <section className="space-y-3">
        <h2>{t('Messaging Channels')}</h2>
        <div className="grid md:grid-cols-2 gap-4">
          {channels.map(channel=><article className="card space-y-2" key={channel.id}>
            <div className="flex items-center gap-2 flex-wrap">
              <Send className="text-accent"/><h3>{channel.name}</h3>
              <span className="ml-auto"><StatusPill tone={channel.enabled?'success':'neutral'}>{t(channel.configured?channel.enabled?'Enabled':'Disabled':'Not configured')}</StatusPill></span>
            </div>
            <a className="inline-flex items-center gap-1 text-accent hover:underline" href={channel.docsUrl} target="_blank" rel="noreferrer">{channel.protocol}<ExternalLink/></a>
            <p>{channel.statusNote}</p>
            <Disclosure title={t('Configuration details')}><p className="muted">{t('Required fields')} · {channel.requiredConfig.join(', ')}</p></Disclosure>
          </article>)}
        </div>
      </section>
      <section className="space-y-3">
        <h2>{t('External Agents')}</h2>
        <div className="grid md:grid-cols-2 gap-4 items-start">
          {agentServices.map(service=><article className="card space-y-3" key={service.id}>
            <div className="flex items-center gap-2 flex-wrap">
              <Plug className="text-accent"/><h3>{service.name}</h3>
              {service.id==='pickle' && service.provenanceRequired && <span className="chip good">{t('Provenance-Gated')}</span>}
              <span className="ml-auto"><StatusPill tone={service.connected?'success':'neutral'}>{t(service.connected?'Connected':'Disconnected')}</StatusPill></span>
            </div>
            <p>{service.description}</p>
            {service.id==='grok-bot' ? <GrokConfig config={grokBotMcpConfig}/> : <p className="muted">{service.configHint}</p>}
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
        <p className="muted">{repriseStatus.note}</p>
        <form className="flex gap-2" onSubmit={e=>{e.preventDefault(); migrate(false)}}>
          <input className="field" required aria-label={t('Reprise export path')} value={path} onChange={e=>setPath(e.target.value)}
            placeholder={t('Absolute path to a Reprise SQLite or JSONL export')}/>
          <button className="btn primary" disabled={!!busy||!path.trim()}><ArrowUpFromLine/>{t(busy==='import'?'Importing…':'Import')}</button>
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
