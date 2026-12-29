import { useEffect, useId, useState } from 'react'
import { Wrench } from 'lucide-react'
import { type McpServerInfo, type NewMcpServer } from '../api'
import { errorText } from '../i18n/said'
import { useApi } from '../workspace'
import { useI18n } from '../i18n'
import { Disclosure, StatusPill, Toggle, errorMessage, stamp, useAction } from './ui'

type Tool = McpServerInfo['tools'][number]

/** Whoever is on the way can read and change what goes to it. */
const isOpen = (url='') => URL.canParse(url) && new URL(url).protocol==='http:' && !/^(localhost|127(\.\d+){3}|\[::1\])$/.test(new URL(url).hostname)

/** Who answered a look, and how fast. */
export function McpAnswer({check:{server,protocolVersion,latencyMs,capabilities}}:{check:Pick<McpServerInfo['check'],'server'|'protocolVersion'|'latencyMs'|'capabilities'>}) {
  const {t} = useI18n()
  return <>
    <p className="muted">{[server?.name && t('Server: {name}',{name:server.name+(server.version?' '+server.version:'')}),protocolVersion && t('Protocol: {version}',{version:protocolVersion}),t('Latency: {ms} ms',{ms:latencyMs})].filter(Boolean).join(' · ')}</p>
    {!!capabilities?.length && <p className="muted">{t('Capabilities: {names}',{names:capabilities.join(', ')})}</p>}
  </>
}

function OpenWarning() {
  const {t} = useI18n()
  return <p className="warning rounded-lg p-3">{t('This address has no encryption of its own. Unless a tunnel or a VPN like Tailscale protects it, others in the network can read and change what a tool gets and answers.')}</p>
}

function AddServer({added}:{added:(server:McpServerInfo)=>void}) {
  const api = useApi(), {t} = useI18n(), group = useId()
  const [open,setOpen] = useState(false)
  const [kind,setKind] = useState<'url'|'command'>('url')
  // It is asked for as it was tried, so that nothing else is saved.
  const [silent,setSilent] = useState<NewMcpServer>()
  const [name,setName] = useState(''), [place,setPlace] = useState(''), [secret,setSecret] = useState('')
  const {busy,error,run} = useAction()
  const program = kind==='command'
  const secrets = () => {
    if (!program) return secret.trim() ? {Authorization:'Bearer '+secret.trim()} : {}
    // A line without a name is for solumd to refuse, so that it is not lost here.
    return Object.fromEntries(secret.split('\n').map(line=>line.trim()).filter(Boolean).map(line=>{ const at = line.indexOf('='); return at<0?[line,'']:[line.slice(0,at).trim(),line.slice(at+1).trim()] }))
  }
  if (!open) return <div><button className="btn" onClick={()=>setOpen(true)}>{t('Add an MCP server')}</button></div>
  const add = (wanted:NewMcpServer) => run('add',async()=>{
    setSilent(undefined)
    try {
      const {server} = await api.addMcpServer(wanted)
      setName('');setPlace('');setSecret('');setOpen(false)
      added(server)
    } catch (failure) {
      if ((failure as {status?:number}).status===502) setSilent({...wanted,keep:true})
      throw failure
    }
  })
  return <form className="card space-y-3" aria-label={t('Add an MCP server')} onChange={()=>setSilent(undefined)} onSubmit={e=>{ e.preventDefault();void add({name:name.trim(),[kind]:place.trim(),secrets:secrets()}) }}>
    <h3>{t('Add an MCP server')}</h3>
    <fieldset className="flex gap-4 flex-wrap" disabled={!!busy}>
      {(['url','command'] as const).map(value=><label key={value} className="flex items-center gap-2"><input type="radio" name={group} checked={kind===value} onChange={()=>{ setKind(value);setPlace('');setSecret('') }}/>{t(value==='url'?'An address':'A program on this computer')}</label>)}
    </fieldset>
    <label className="block space-y-1"><span>{t('Name')}</span><input className="field" required maxLength={80} value={name} disabled={!!busy} onChange={e=>setName(e.target.value)}/></label>
    <label className="block space-y-1"><span>{t(program?'Command that starts it':'Address of the server')}</span>
      <input className="field" required spellCheck={false} value={place} disabled={!!busy} placeholder={program?'npx -y some-mcp-server':'https://example.com/mcp'} onChange={e=>setPlace(e.target.value)}/></label>
    <label className="block space-y-1"><span>{t(program?'Secrets for it, one NAME=value on each line (optional)':'Access token (optional)')}</span>
      {program ? <textarea className="field" rows={2} spellCheck={false} autoComplete="off" value={secret} disabled={!!busy} onChange={e=>setSecret(e.target.value)}/>
        : <input className="field" type="password" autoComplete="off" value={secret} disabled={!!busy} onChange={e=>setSecret(e.target.value)}/>}</label>
    <p className={program?'warning rounded-lg p-3':'muted'}>{t(program?'Solum starts this program with all your rights, now and whenever one of its tools is used. Add only a program that you trust.':'Solum asks this address which tools it has. Nothing about your workspace is sent.')}</p>
    <p className="muted">{t(program?'Put no secret into the command. Solum shows and keeps it as it is.':'Put no secret into the address. Solum shows and keeps it as it is.')}</p>
    {!program && isOpen(place) && <OpenWarning/>}
    <div className="actions"><button type="button" className="btn" disabled={!!busy} onClick={()=>{ setSecret('');setSilent(undefined);setOpen(false) }}>{t('Cancel')}</button>
    <button className="btn" disabled={!!busy||!name.trim()||!place.trim()}>{t(busy?'Looking…':program?'Start it and look':'Look at its tools')}</button></div>
    {error && <p role="alert">{error}</p>}
    {silent && <div className="space-y-2"><p className="muted">{t('You can also save it as it is, for example when it is off now, and look at its tools later.')}</p>
      <button type="button" className="btn" disabled={!!busy} onClick={()=>void add(silent)}>{t('Save it all the same')}</button></div>}
  </form>
}

function ServerCard({server,changed,removed}:{server:McpServerInfo; changed:(server:McpServerInfo)=>void; removed:()=>void}) {
  const api = useApi(), {t,locale} = useI18n()
  const [leaving,setLeaving] = useState(false), [title,setTitle] = useState<string>()
  const {check} = server
  const {busy,error,run} = useAction()
  const allow = (tool:Tool,mode:Tool['mode']) => run('tool',async()=>changed((await api.allowMcpTool(server.id,tool,mode)).server))
  return <article className="card space-y-3" aria-label={server.name}>
    <div className="flex items-center gap-2 flex-wrap"><Wrench className="text-accent"/><h3>{server.name}</h3>
      <StatusPill tone={check.ok?'success':'destructive'}>{t(check.ok?'Answered':'Did not answer')}</StatusPill>
      <span className="ml-auto"><Toggle label={t('Use {name} in the chat',{name:server.name})} checked={server.enabled} disabled={!!busy} onChange={on=>void run('switch',async()=>changed((await api.switchMcpServer(server.id,on)).server))}/></span></div>
    <p className="muted break-all"><code>{server.url ?? server.command?.map(word=>/\s|^$/.test(word)?JSON.stringify(word):word).join(' ')}</code>{!!server.secrets.length && ' · '+server.secrets.join(', ')}</p>
    {isOpen(server.url) && <OpenWarning/>}
    {check.ok ? <McpAnswer check={check}/> : <div role="status" className="warning rounded-lg p-3 space-y-1"><p>{check.error ? errorText(check.error,check.errorText,locale) : t('Could not reach the server.')}</p>
      {!!server.tools.length && <p>{t('These are the tools from before, with what you allowed.')}</p>}</div>}
    <Disclosure title={t('Tools: {count}',{count:server.tools.length})}>
      {server.tools.length ? <ul className="divide-y">{server.tools.map(tool=><li key={tool.name} className="py-2 space-y-1">
        <div className="flex items-center gap-2 flex-wrap"><strong className="break-all">{tool.name}</strong>
          <select className="field ml-auto !w-auto" aria-label={t('Use of {tool}',{tool:tool.name})} value={tool.mode} disabled={!!busy} onChange={e=>void allow(tool,e.target.value as Tool['mode'])}>
            <option value="off">{t('Off')}</option><option value="ask">{t('Ask before each call')}</option>
            {(tool.readOnly&&!tool.outside||tool.mode==='free') && <option value="free">{t('Use without asking')}</option>}
          </select></div>
        {tool.description && <p className="muted break-words">{tool.description}</p>}
        {tool.readOnly && <p className="muted text-xs">{t('The server says that it changes nothing. Solum cannot check that.')}</p>}
        {tool.outside && <p className="muted text-xs">{t('The server says that it reaches outside or can destroy something.')}</p>}
        {tool.changed && <p className="warning rounded-lg p-2">{t('The server says something else about this tool now, so it is off. Read it before you allow it again.')}</p>}
      </li>)}</ul> : <p className="muted">{t(check.ok?'The server lists no tools.':'Solum has not seen its tools yet.')}</p>}
      {check.toolsTruncated && <p className="muted">{t('The server lists more tools than are shown.')}</p>}
      {!!check.toolsWithheld && <p className="warning rounded-lg p-2">{t('Tools left out, because the server has put one of your secrets into their name or input: {count}',{count:check.toolsWithheld})}</p>}
    </Disclosure>
    <p className="muted">{t('Last checked {time}',{time:stamp(check.checkedAt,locale)})}</p>
    {title!==undefined && <form className="flex gap-2 flex-wrap" onSubmit={e=>{ e.preventDefault();void run('name',async()=>{ changed((await api.renameMcpServer(server.id,title.trim())).server);setTitle(undefined) }) }}>
      <input className="field" autoFocus required maxLength={80} aria-label={t('Name')} value={title} disabled={!!busy} onChange={e=>setTitle(e.target.value)}/>
      <button className="btn" disabled={!!busy||!title.trim()}>{t('Save')}</button><button type="button" className="btn" disabled={!!busy} onClick={()=>setTitle(undefined)}>{t('Cancel')}</button></form>}
    {leaving ? <div role="group" aria-label={t('Remove {item}',{item:server.name})} className="space-y-2"><p>{t('Solum forgets this server and its secrets. What its tools did stays.')}</p>
      <div className="actions"><button className="btn" disabled={!!busy} onClick={()=>setLeaving(false)}>{t('Cancel')}</button>
        <button className="btn danger" disabled={!!busy} onClick={()=>void run('remove',async()=>{ await api.removeMcpServer(server.id);removed() })}>{t('Remove')}</button></div></div>
      : <div className="actions"><button className="btn" disabled={!!busy} onClick={()=>void run('look',async()=>changed((await api.refreshMcpServer(server.id)).server))}>{t(busy==='look'?'Looking…':'Look again')}</button>
        <button className="btn" disabled={!!busy} aria-label={t('Rename {item}',{item:server.name})} onClick={()=>setTitle(server.name)}>{t('Rename')}</button>
        <button className="btn" disabled={!!busy} aria-label={t('Remove {item}',{item:server.name})} onClick={()=>setLeaving(true)}>{t('Remove')}</button></div>}
    {error && <p role="alert">{error}</p>}
  </article>
}

/** The servers whose tools a model may use in the chat. */
export function McpServersSection() {
  const api = useApi(), {t} = useI18n()
  const [servers,setServers] = useState<McpServerInfo[]>(), [error,setError] = useState('')
  useEffect(()=>{
    let here = true
    api.mcpServers().then(({servers})=>{ if (here) setServers(servers) },failure=>{ if (here) setError(errorMessage(failure)) })
    return ()=>{ here = false }
  },[api])
  return <section className="space-y-3">
    <h2>{t('Tools for the chat')}</h2>
    <p className="muted">{t('Add an MCP server, like the one of another agent, and choose which of its tools a model may use for you in the chat. Every tool is off at first.')}</p>
    {error && <p role="alert">{error}</p>}
    <div className="grid md:grid-cols-2 gap-4 items-start">
      {servers?.map(server=><ServerCard key={server.id} server={server} changed={next=>setServers(list=>list?.map(item=>item.id===next.id?next:item))} removed={()=>setServers(list=>list?.filter(({id})=>id!==server.id))}/>)}
      <AddServer added={server=>setServers(list=>[...list??[],server])}/>
    </div>
  </section>
}
