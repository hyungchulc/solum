import { useEffect, useState, type ReactNode } from 'react'
import { Plus, ShieldCheck, X } from 'lucide-react'
import { api, type Bootstrap, type ExclusionRules, type ExecutionGateDecision, type ProtectedActionType, type ProvenanceTag } from '../api'
import { Disclosure, MetricWidget, StatusPill, errorMessage, stamp, useAction, type ViewProps } from './ui'

function tags(values:string[],draft:string) {
  return [...new Set([...values,...draft.split(',').map(t=>t.trim()).filter(Boolean)])]
}

function TagEditor({label,initial,name}:{label:string; initial:string[]; name:string}) {
  const [items,setItems] = useState(initial)
  const [draft,setDraft] = useState('')
  function add() {
    setItems(tags(items,draft))
    setDraft('')
  }
  return <div className="space-y-2">
    <div className="flex gap-2">
      <input name={name} className="field" aria-label={label} value={draft} placeholder={label}
        onChange={e=>setDraft(e.target.value)} onKeyDown={e=>{
          if (!e.nativeEvent.isComposing && (e.key==='Enter'||e.key===',')) { e.preventDefault(); add() }
        }}/>
      <button type="button" className="btn" aria-label={'Add '+label} onClick={add} disabled={!draft.trim()}><Plus/></button>
    </div>
    <div className="flex flex-wrap gap-1.5 max-h-28 overflow-auto">
      {items.map(item=><span className="chip whitespace-normal max-w-full" key={item}>
        <input type="hidden" name={name+'-tag'} value={item}/>
        <span className="break-all">{item}</span>
        <button type="button" aria-label={'Remove '+item+' from '+label} onClick={()=>setItems(items.filter(i=>i!==item))}><X/></button>
      </span>)}
    </div>
  </div>
}

export function ExclusionEditor({rules,busy,save,children}:{
  rules:ExclusionRules; busy:boolean; save:(next:ExclusionRules)=>void; children:ReactNode
}) {
  return <form onSubmit={e=>{
    e.preventDefault()
    const values = new FormData(e.currentTarget)
    const list = (key:string)=>tags(values.getAll(key+'-tag').map(String),String(values.get(key)??''))
    save({excludeApps:list('apps'),excludeNotifications:{apps:list('sources'),keywords:list('keywords')}})
  }}>
    <fieldset className="space-y-4 min-w-0" disabled={busy}>
      <div className="grid xl:grid-cols-2 gap-5 in-[dialog]:grid-cols-1">
        <section className="space-y-2">
          <h3>Exclude App</h3>
          <TagEditor label="App name or bundle ID" initial={rules.excludeApps} name="apps"/>
        </section>
        <section className="space-y-2">
          <h3>Exclude Notifications</h3>
          <TagEditor label="Notification app" initial={rules.excludeNotifications.apps} name="sources"/>
          <TagEditor label="Notification keyword" initial={rules.excludeNotifications.keywords} name="keywords"/>
        </section>
      </div>
      <div className="actions">{children}</div>
    </fieldset>
  </form>
}

const actions:ProtectedActionType[] = ['send_message','send_email','http_post','shell_exec','delete_record','memory_commit_upper','vm_command','agent_service_call']
const sources:ProvenanceTag[] = ['web','mail','message','notification','ocr','file','tool_output','agent_service','user_direct','approved_plan']

function Verdict({allowed}:{allowed:boolean}) {
  return <StatusPill tone={allowed?'success':'destructive'}>{allowed?'Allowed':'Blocked'}</StatusPill>
}

function GateTester({refresh}:Pick<ViewProps,'refresh'>) {
  const [provenance,setProvenance] = useState<ProvenanceTag>('web')
  const [decision,setDecision] = useState<ExecutionGateDecision>()
  const {run,busy,error,clear} = useAction(refresh)
  const options = actions.map(action=><option key={action}>{action}</option>)
  return <section className="card space-y-3">
    <h2 className="flex items-center gap-2"><ShieldCheck className="text-accent"/>Provenance Execution Gate</h2>
    <p className="muted">Test a request without executing it. The audit log records each test.</p>
    <form onChange={()=>{setDecision(undefined); clear()}} onSubmit={e=>{
      e.preventDefault()
      const values = new FormData(e.currentTarget)
      const value = (key:string)=>String(values.get(key)??'').trim()
      setDecision(undefined)
      void run('test',async()=>setDecision(await api.testGate({
        action:value('action') as ProtectedActionType, target:value('target'), provenance,
        ...(provenance==='approved_plan' && {
          approvalId:value('approvalId'), approvedTarget:value('approvedTarget'), approvedAction:value('approvedAction') as ProtectedActionType,
        }),
      })))
    }}>
      <fieldset disabled={!!busy} className="grid md:grid-cols-3 gap-3">
        <label>Provenance<select className="field" value={provenance} onChange={e=>setProvenance(e.target.value as ProvenanceTag)}>
          {sources.map(tag=><option key={tag}>{tag}</option>)}
        </select></label>
        <label>Action<select className="field" name="action">{options}</select></label>
        <label>Target<input className="field" name="target" required pattern=".*\S.*" defaultValue="team-chat"/></label>
        {provenance==='approved_plan' && <>
          <label>Approval ID<input className="field" name="approvalId"/></label>
          <label>Approved action<select className="field" name="approvedAction">{options}</select></label>
          <label>Approved target<input className="field" name="approvedTarget"/></label>
        </>}
        <div className="flex flex-wrap items-center gap-3 md:col-span-3">
          <button className="btn primary">{busy?'Testing…':'Test Gate'}</button>
          {decision && <p role="status" className="flex-1"><Verdict allowed={decision.allowed}/> {decision.reason}</p>}
        </div>
      </fieldset>
    </form>
    {error && <p role="alert">{error}</p>}
  </section>
}

function AuditLog({initial}:{initial:Bootstrap['audit']}) {
  const [entries,setEntries] = useState(initial)
  const [error,setError] = useState('')
  useEffect(()=>{
    setEntries(initial)
    setError('')
    const controller = new AbortController()
    let timer:number
    async function poll() {
      try {
        const {audit} = await api.security(controller.signal)
        if (!controller.signal.aborted) { setEntries(audit); setError('') }
      } catch (e) {
        if (!controller.signal.aborted) setError(errorMessage(e))
      } finally {
        if (!controller.signal.aborted) timer = window.setTimeout(poll,5000)
      }
    }
    timer = window.setTimeout(poll,5000)
    return ()=>{controller.abort();clearTimeout(timer)}
  },[initial])
  return <Disclosure title="Security Audit Log">
    {error && <p role="alert">Couldn’t refresh the audit log. {error}</p>}
    <div className="table-wrap">{entries.length ? <table>
      <thead><tr><th>Time</th><th>Verdict</th><th>Source</th><th>Action and target</th><th>Reason</th></tr></thead>
      <tbody>{entries.map(entry=><tr key={entry.id}>
        <td className="whitespace-nowrap">{stamp(entry.checkedAt)}</td>
        <td><Verdict allowed={entry.allowed}/></td>
        <td>{entry.provenance}<div className="muted">{entry.actor}</div></td>
        <td>{entry.action}<div className="muted">{entry.target}</div></td>
        <td>{entry.reason}<p className="muted">{entry.summary}</p></td>
      </tr>)}</tbody>
    </table> : <p className="empty">No gate decisions yet.</p>}</div>
  </Disclosure>
}

export function SecurityView({data,refresh}:ViewProps) {
  const {run,busy,error} = useAction(refresh)
  const [saved,setSaved] = useState(0)
  return <>
    <div className="page">
      <div className="metric-grid">
        <MetricWidget label="Provenance Gate" value="Active" tone="success" hint="Protected actions are checked"/>
        <MetricWidget label="Blocked attempts" value={data.audit.filter(entry=>!entry.allowed).length} hint="Recorded gate decisions"/>
        <MetricWidget label="Excluded apps" value={data.exclusionRules.excludeApps.length} hint="Filtered before storage"/>
      </div>
      {data.databaseRights==='shared' && <p role="alert">Other accounts on this computer may be able to read your database, because its drive does not keep file permissions. Move the workspace to another drive to protect it.</p>}
      {data.databaseRights==='unknown' && <p role="status">Unverified: Solum could not check whether other accounts on this computer can read your database.</p>}
      <section className="card space-y-4">
        <h2>Privacy exclusions</h2>
        <p className="muted">Filter sensitive content before storage. Press Enter to add a tag or paste a comma-separated list.</p>
        <ExclusionEditor key={saved+JSON.stringify(data.exclusionRules)} rules={data.exclusionRules} busy={!!busy}
          save={rules=>run('save',async()=>{await api.saveRules(rules);setSaved(n=>n+1)})}>
          {error && <p role="alert">{error}</p>}
          <button className="btn primary">{busy?'Saving…':'Save exclusions'}</button>
        </ExclusionEditor>
      </section>
      <GateTester refresh={refresh}/>
      <AuditLog initial={data.audit}/>
    </div>
  </>
}
