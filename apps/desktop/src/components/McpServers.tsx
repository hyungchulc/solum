import { useEffect, useId, useState } from 'react'
import { Wrench } from 'lucide-react'
import { type McpServerInfo, type McpSignIn, type NewMcpServer } from '../api'
import { errorText } from '../i18n/said'
import { useApi } from '../workspace'
import { useLedHere } from '../openedConnection'
import { useI18n } from '../i18n'
import { CopyText, Disclosure, StatusPill, Toggle, errorMessage, stamp, useAction } from './ui'

type Tool = McpServerInfo['tools'][number]

/** Whoever is on the way can read and change what goes to it. */
const isOpen = (url='') => URL.canParse(url) && new URL(url).protocol==='http:' && !/^(localhost|127(\.\d+){3}|\[::1\])$/.test(new URL(url).hostname)

/** Who answered a look, and how fast. */
export function McpAnswer({check:{server,protocolVersion,latencyMs,capabilities,offers}}:{check:Pick<McpServerInfo['check'],'server'|'protocolVersion'|'latencyMs'|'capabilities'|'offers'>}) {
  const {t} = useI18n()
  const some = (of?:{count:number;more?:true}) => of && of.count+(of.more?'+':'')
  return <>
    <p className="muted">{[server?.name && t('Server: {name}',{name:server.name+(server.version?' '+server.version:'')}),protocolVersion && t('Protocol: {version}',{version:protocolVersion}),t('Latency: {ms} ms',{ms:latencyMs}),offers?.resources && t('Resources: {count}',{count:some(offers.resources)!}),offers?.prompts && t('Prompts: {count}',{count:some(offers.prompts)!})].filter(Boolean).join(' · ')}</p>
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
    {!program && <p className="muted">{t('Leave the token empty if you sign in at this server in the browser. Solum offers that when the server asks for it.')}</p>}
    <p className="muted">{t(program?'Put no secret into the command. Solum shows and keeps it as it is.':'Put no secret into the address. Solum shows and keeps it as it is.')}</p>
    {!program && isOpen(place) && <OpenWarning/>}
    <div className="actions"><button type="button" className="btn" disabled={!!busy} onClick={()=>{ setSecret('');setSilent(undefined);setOpen(false) }}>{t('Cancel')}</button>
    <button className="btn" disabled={!!busy||!name.trim()||!place.trim()}>{t(busy?'Looking…':program?'Start it and look':'Look at its tools')}</button></div>
    {error && <p role="alert">{error}</p>}
    {silent && <div className="space-y-2"><p className="muted">{t('You can also save it as it is, for example when it is off now, and look at its tools later.')}</p>
      <button type="button" className="btn" disabled={!!busy} onClick={()=>void add(silent)}>{t('Save it all the same')}</button></div>}
  </form>
}

/** How often the app looks whether the browser has come back to solumd. */
const LOOK_MS = 2000

/** The sign-in at a server. Solum opens nothing itself: the user sees where it leads and goes there. */
function SignIn({server,changed}:{server:McpServerInfo; changed:(server:McpServerInfo)=>void}) {
  const api = useApi(), {t,locale} = useI18n(), {account,signingIn,signInProblem} = server, key = server.id
  const [made,setMade] = useState<McpSignIn>(), [client,setClient] = useState<string>(), [secret,setSecret] = useState(''), [unsure,setUnsure] = useState(false)
  const {busy,error,run} = useAction(), waits = !!signingIn
  // Another window can have started one since, and then this address is worth nothing any more.
  const ready = made?.until===signingIn?.until ? made : undefined
  useEffect(()=>{
    if (!waits) return
    let here = true
    const timer = setInterval(()=>void api.mcpServers().then(({servers})=>{ const now = servers.find(({id})=>id===key); if (here && now) changed(now) },()=>{}),LOOK_MS)
    return ()=>{ here = false;clearInterval(timer) }
  // `changed` is another function on every render, and does the same.
  },[api,key,waits]) // eslint-disable-line react-hooks/exhaustive-deps
  if (!account) return null
  const own = client ?? account.clientId ?? '', wants = account.state!=='in' || !!account.more
  const start = () => run('start',async()=>{
    setUnsure(false)
    const {signIn,server:now} = await api.signInMcpServer(key,own.trim()?{clientId:own.trim(),...(secret.trim()&&{clientSecret:secret.trim()})}:{})
    setSecret('');setMade(signIn);changed(now)
  })
  const cancel = () => run('cancel',async()=>changed((await api.cancelMcpSignIn(key)).server))
  const signOut = () => run('out',async()=>{ const {server:now,revoked} = await api.signOutMcpServer(key);changed(now);setUnsure(!revoked) })
  const host = (address:string) => URL.canParse(address) ? new URL(address).host : address
  return <div role="group" aria-label={t('Sign in')} className="space-y-2">
    {account.state==='in' && account.issuer && <p>{t('Signed in at {host} since {time}',{host:host(account.issuer),time:account.since?stamp(account.since,locale):'?'})}</p>}
    {account.state==='in' && !!account.scopes?.length && <p className="muted break-words">{t('Rights: {scopes}',{scopes:account.scopes.join(', ')})}</p>}
    {account.more && <p className="warning rounded-lg p-3 break-words">{t('The server wants more rights: {scopes}',{scopes:account.more.join(', ')})}</p>}
    {account.state!=='in' && <p className="warning rounded-lg p-3">{t(account.state==='out'?'You are signed out of this server. Sign in again under Connections.':account.issuer?'The sign-in at this server has ended. Sign in again under Connections.':'This server wants you to sign in.')}</p>}
    {unsure && account.state==='out' && <p role="status" className="muted">{t('Signed out. The service has not confirmed that the access has ended, so end it there too if that matters.')}</p>}
    {signingIn ? <div className="space-y-2">
      {ready ? <>
        <p>{t('You sign in at {host}. This server has named that address, and Solum cannot check who is behind it. Go there only if you know it.',{host:ready.host})}</p>
        {host(ready.issuer)!==ready.host && <p className="muted wrap-anywhere">{t('It belongs to the service {issuer}.',{issuer:ready.issuer})}</p>}
        {!!ready.scopes.length && <p className="muted break-words">{t('Solum asks there for these rights: {scopes}',{scopes:ready.scopes.join(', ')})}</p>}
        <p><a className="btn primary" href={ready.address} target="_blank" rel="noreferrer">{t('Go to {host}',{host:ready.host})}</a></p>
        <Disclosure title={t('Or copy the address into your browser')}><CopyText text={ready.address}/></Disclosure>
        <p role="status" className="muted">{t('Solum waits until {time} for you to come back.',{time:stamp(ready.until,locale)})}</p>
      </> : !busy && <p role="status" className="muted">{t('A sign-in that was started before still waits. Start it again if you have lost the page.')}</p>}
    </div> : signInProblem && <p role="alert">{errorText(signInProblem.error,signInProblem.errorText,locale)}</p>}
    {wants && !ready && <Disclosure title={t('I have a client ID of my own')} defaultOpen={!!account.clientId}>
      <p className="muted">{t('Some services let in only apps that you have registered there. Register {address} there as the address to come back to, with any port, and enter what you get.',{address:'http://127.0.0.1/callback'})}</p>
      <label className="block space-y-1"><span>{t('Client ID')}</span><input className="field" spellCheck={false} autoComplete="off" value={own} disabled={!!busy} onChange={e=>setClient(e.target.value)}/></label>
      <label className="block space-y-1"><span>{t('Client secret (optional)')}</span><input className="field" type="password" autoComplete="off" value={secret} disabled={!!busy} onChange={e=>setSecret(e.target.value)}/></label>
    </Disclosure>}
    {!server.enabled && wants && <p className="muted">{t('Switch this server on before you sign in.')}</p>}
    <div className="actions">
      {signingIn && <button className="btn" disabled={!!busy} onClick={()=>void cancel()}>{t('Cancel')}</button>}
      {wants && !ready && <button className="btn" disabled={!!busy||!server.enabled} onClick={()=>void start()}>{t(busy==='start'?'Looking…':account.issuer?'Sign in again':'Sign in')}</button>}
      {account.state==='in' && <button className="btn" disabled={!!busy} onClick={()=>void signOut()}>{t('Sign out')}</button>}
    </div>
    {error && <p role="alert">{error}</p>}
  </div>
}

function ServerCard({server,changed,removed}:{server:McpServerInfo; changed:(server:McpServerInfo)=>void; removed:()=>void}) {
  const api = useApi(), {t,locale} = useI18n()
  const [leaving,setLeaving] = useState(false), [title,setTitle] = useState<string>()
  const {check} = server, signInFirst = !check.ok && !!server.account && server.account.state!=='in'
  const {busy,error,run} = useAction()
  const allow = (tool:Tool,mode:Tool['mode']) => run('tool',async()=>changed((await api.allowMcpTool(server.id,tool,mode)).server))
  const led = useLedHere('mcp',server.id)
  return <article className="card space-y-3" aria-label={server.name} ref={led} tabIndex={-1}>
    <div className="flex items-center gap-2 flex-wrap"><Wrench className="text-accent"/><h3>{server.name}</h3>
      <StatusPill tone={signInFirst?'warning':check.ok?'success':'destructive'}>{t(signInFirst?'Sign-in needed':check.ok?'Answered':'Did not answer')}</StatusPill>
      <span className="ml-auto"><Toggle label={t('Use {name} in the chat',{name:server.name})} checked={server.enabled} disabled={!!busy} onChange={on=>void run('switch',async()=>changed((await api.switchMcpServer(server.id,on)).server))}/></span></div>
    <p className="muted break-all"><code>{server.url ?? server.command?.map(word=>/\s|^$/.test(word)?JSON.stringify(word):word).join(' ')}</code>{!!server.secrets.length && ' · '+server.secrets.join(', ')}</p>
    {isOpen(server.url) && <OpenWarning/>}
    <SignIn server={server} changed={changed}/>
    {check.ok ? <McpAnswer check={check}/> : !signInFirst && <div role="status" className="warning rounded-lg p-3 space-y-1"><p>{check.error ? errorText(check.error,check.errorText,locale) : t('Could not reach the server.')}</p>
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
      {!!check.toolsUnusable && <p className="muted">{t('Tools left out, because what they want in a header breaks the rules of MCP: {count}',{count:check.toolsUnusable})}</p>}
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
export function McpServersSection({serverId}:{serverId?:string}={}) {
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
      {servers?.filter(server=>!serverId||server.id===serverId).map(server=><ServerCard key={server.id} server={server} changed={next=>setServers(list=>list?.map(item=>item.id===next.id?next:item))} removed={()=>setServers(list=>list?.filter(({id})=>id!==server.id))}/>)}
      {!serverId && <AddServer added={server=>setServers(list=>[...list??[],server])}/>}
    </div>
  </section>
}
