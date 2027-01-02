import { onWindowFocus } from '../windowFocus'
import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react'
import { Laptop } from 'lucide-react'
import type { AgentEntryPreview, LocalAgentsState } from '../api'
import { useI18n } from '../i18n'
import { errorText } from '../i18n/said'
import { useApi } from '../workspace'
import { ForestGrantsCard, type ForestGrantsClient } from './ForestGrantsCard'
import { ProgramMark } from './ProgramBrand'
import { CopyText, Disclosure, StatusPill, errorMessage, stamp, useAction, type ViewProps } from './ui'

type Program = LocalAgentsState['programs'][number]
const LOOK_MS = 10_000
const MARKS = { claude: 'claude', codex: 'codex', grok: 'grok-cli', grokBuild: 'grok-build', antigravity: 'antigravity', opencode: 'opencode' } as const

/** One press from the row of an agent to what it may read and do (issue 524). */
function AgentRights({ agentId, name, workspaceKey }: { agentId: string; name: string; workspaceKey?: string }) {
  const api = useApi(), { t } = useI18n(), [open, setOpen] = useState(false)
  const client = useMemo<ForestGrantsClient>(() => ({
    load: api.forestGrants, grant: api.allowForestAgent, revoke: api.revokeForestAgent,
    decline: api.declineForestAgent, turn: api.switchForestAgent, choices: api.forestChoices,
  }), [api])
  return <Disclosure title={t('What {name} may read and do', { name })} onOpen={setOpen}>
    {open && <ForestGrantsCard client={client} workspaceKey={workspaceKey} onlyAgentId={agentId} heading={t('What {name} can read', { name })}/>}
  </Disclosure>
}

/** The programs on this computer that can use Solum over its tool server: Claude Code, Codex, Grok CLI, Grok Build, Antigravity, OpenCode and any others by hand. */
export function LocalAgents({ enabled, refresh, workspaceKey, active = true, onBusy }: { active?: boolean; onBusy?: (busy: boolean) => void; enabled: boolean; workspaceKey?: string } & Pick<ViewProps, 'refresh'>) {
  const api = useApi(), { t, locale } = useI18n(), { busy, error, run } = useAction()
  useEffect(() => onBusy?.(!!busy), [busy, onBusy])
  const [state, setState] = useState<LocalAgentsState>(), [lost, setLost] = useState(''), [asking, setAsking] = useState<AgentEntryPreview>(), [taking, setTaking] = useState<string>()
  const [name, setName] = useState(''), [done, setDone] = useState(''), newest = useRef(0), status = useRef<HTMLParagraphElement>(null)
  const show = (next: LocalAgentsState) => { newest.current++; setState(next); setLost('') }
  const look = useCallback(() => {
    const mine = ++newest.current
    return api.localAgents().then(next => { if (mine === newest.current) { setState(next); setLost('') } }, failure => { if (mine === newest.current) setLost(errorMessage(failure)) })
  }, [api])
  useEffect(() => {
    if (!active) return
    void look()
    const again = () => { if (!document.hidden) void look() }, timer = setInterval(again, LOOK_MS)
    const stopFocus = onWindowFocus(again)
    return () => { newest.current++; clearInterval(timer); stopFocus() }
  }, [look, active])
  // The keyboard and a screen reader follow to what became of it.
  useEffect(() => { if (done) status.current?.focus() }, [done])
  const ask = (action: AgentEntryPreview['action'], { cli }: Program) => run(cli, async () => { setDone(''); setTaking(undefined); setAsking(undefined); setAsking((await api.previewAgentEntry(action, cli)).preview) })
  const carryOut = (seen: AgentEntryPreview) => run(seen.cli, async () => {
    setDone(''); setAsking(undefined)
    // When it did not count, only a look can say what is there now.
    const { result, state: next } = await api.applyAgentEntry(seen).catch((failure: unknown) => { void look(); throw failure })
    show(next)
    const why = result.problem ? ' ' + errorText(result.problem.message, result.problem.text, locale) : ''
    setDone(seen.action === 'add' ? result.ok ? t('{name} can use Solum from its next start on.', { name: seen.name }) : t('{name} was not added.', { name: seen.name }) + why
      : t('{name} gets nothing more from Solum.', { name: seen.name }) + (result.ok ? '' : ' ' + t('Its settings still name Solum, which has no effect.') + why))
    void refresh()
  })
  const add = (event: FormEvent) => { event.preventDefault(); void run('new', async () => { setDone(''); show((await api.addLocalAgent(name)).state); setDone(t('{name} is let in. Now put the lines below into its settings.', { name: name.trim() })); setName('') }) }
  const remove = (id: string, called: string) => run(id, async () => { setDone(''); show((await api.removeLocalAgent(id)).state); setTaking(undefined); setDone(t('{name} gets nothing more from Solum.', { name: called })); void refresh() })
  if (!state) return lost ? <p role="alert">{lost}</p> : null
  const seen = (called: string, agent: NonNullable<Program['agent']>) => agent.lastSeenAt
    ? t('Connected, last seen at {time}', { time: stamp(agent.lastSeenAt, locale) })
    : t('Waiting for the first contact. Restart {name} if it is open, then ask it to use Solum.', { name: called })

  const question = (shown: AgentEntryPreview) => <div role="group" aria-label={t(shown.action === 'add' ? 'Add Solum to {name}?' : 'End the access of {name}?', { name: shown.name })} className="warning rounded-lg p-3 space-y-2">
    {shown.action === 'add' ? <>
      <p>{t('It can then read your records, meetings and screen captures in Solum, also while Solum is closed. It asks you before it changes anything, and reads your memory only after your yes under “Memory Forest access”. What it reads goes to the model that it uses.')}</p>
      <p className="muted">{t('Its key is made for it alone and stays in a file on this computer that only your account can read. It is in no command.')}</p>
    </> : <p>{t('It is refused from its next request on, also while it is running. Its permission for the memory ends too.')}</p>}
    {shown.problem ? <p role="alert">{errorText(shown.problem.message, shown.problem.text, locale)}{shown.action === 'remove' && ' ' + t('Its settings still name Solum, which has no effect.')}</p>
      : shown.commands.length > 0 && <><p>{t('Solum runs exactly this:')}</p><pre className="break-all whitespace-pre-wrap">{shown.commands.join('\n')}</pre><p className="muted break-all">{t('It changes {file}. Solum keeps a copy of the file from before.', { file: shown.file })}</p></>}
    {!shown.problem && shown.commands.length === 0 && (!!shown.added?.length || !!shown.removed?.length) && <>
      <p>{t('Solum writes exactly these lines into {file}:', { file: shown.file })}</p>
      <pre className="extension-diff" role="group" tabIndex={0} aria-label={t('Lines that change in {file}', { file: shown.file })}>
        {shown.removed?.map((text, index) => <span key={'-' + index} className="taken">{'- ' + text + '\n'}</span>)}
        {shown.added?.map((text, index) => <span key={'+' + index} className="put">{'+ ' + text + '\n'}</span>)}
      </pre>
      <p className="muted break-all">{t('It changes {file}. Solum keeps a copy of the file from before.', { file: shown.file })}</p>
    </>}
    {shown.notes.map(note => <p key={note.message}>{errorText(note.message, note.text, locale)}</p>)}
    <div className="actions"><button type="button" className="btn" autoFocus disabled={!!busy} onClick={() => setAsking(undefined)}>{t('Cancel')}</button>
      {shown.action === 'add' ? <button type="button" className="btn primary" disabled={!!busy || !!shown.problem} onClick={() => void carryOut(shown)}>{t('Add Solum')}</button>
        : <button type="button" className="btn danger" disabled={!!busy} onClick={() => void carryOut(shown)}>{t('End access')}</button>}</div>
  </div>

  const program = (one: Program) => {
    const { cli, name: called, here, file, entry, agent, problem } = one, works = !!agent && entry === 'ok'
    return <li key={cli} className="py-3 space-y-2">
      <div className="flex flex-wrap items-center gap-3">
        <ProgramMark id={MARKS[cli]} size={32}/>
        <div className="min-w-0 flex-1 basis-64"><strong>{called}</strong>
          <p className="muted text-sm">{agent ? seen(called, agent) : here ? t('Solum is not added to it.') : t('Solum does not find it on this computer.')}</p>
          {here && <p className="muted text-xs break-all">{file}</p>}</div>
        <StatusPill tone={!enabled && works ? 'warning' : works ? 'success' : agent || entry === 'old' ? 'warning' : 'neutral'}>{t(!enabled && works ? 'Switched off' : works ? (agent?.lastSeenAt ? 'Connected' : 'Added') : agent || entry === 'old' ? 'Needs a look' : 'Not added')}</StatusPill>
        {!works && here && <button type="button" className="btn" disabled={!!busy || !state.supported} aria-label={t('Add Solum to {name}…', { name: called })} onClick={() => void ask('add', one)}>{t('Add…')}</button>}
        {(agent || entry === 'old') && <button type="button" className="btn" disabled={!!busy} aria-label={t('End the access of {name}…', { name: called })} onClick={() => void ask('remove', one)}>{t('End access…')}</button>}
      </div>
      {agent && !works && !problem && <p className="text-warning">{t('It is let in, but its settings do not name Solum any more. Add it again, or end its access.')}</p>}
      {!agent && entry === 'old' && <p className="text-warning">{t('Its settings name Solum, but it is not let in, such as after a restore. Add it again, or take the entry out.')}</p>}
      {problem && <p className="text-warning break-words">{errorText(problem.message, problem.text, locale)}</p>}
      {asking?.cli === cli && question(asking)}
      {agent && <AgentRights agentId={agent.id} name={called} workspaceKey={workspaceKey}/>}
    </li>
  }

  return <article className="card space-y-3" aria-label={t('Let other AI programs use your Solum')}>
    <div className="flex items-center gap-2"><Laptop className="text-accent"/><h3>{t('Let other AI programs use your Solum')}</h3></div>
    <p>{t('Claude Code, Codex and others can then read and suggest things here, as far as you allow it. To have them answer in Solum, go to Settings → Models.')}</p>
    <p className="muted">{t('Each program that is installed here has its own key, so you can take back one without the others.')}</p>
    {!state.supported && <p role="status">{t('Solum cannot add itself to agents on Windows yet.')}</p>}
    {!enabled && <p role="status">{t('Access for agents is switched off in Settings, so none of them gets anything now.')}</p>}
    {(error || lost) && <p role="alert">{error || lost}</p>}
    {done && <p ref={status} tabIndex={-1} role="status" className="break-words">{done}</p>}
    {state.programs.length > 0 ? <ul className="divide-y">{state.programs.map(program)}</ul>
      : <p className="muted">{t('Solum does not find a program it knows on this computer yet.')}</p>}
    <Disclosure title={t('Another agent')}><div className="space-y-3">
      <p className="muted">{t('Give it a name and let it in. Then put its command, or the lines for a JSON file, into the settings for MCP servers of that agent.')}</p>
      <form className="flex gap-2" onSubmit={add}><input className="field" required maxLength={60} aria-label={t('Name of the agent')} placeholder={t('Name of the agent')} value={name} disabled={!!busy || !state.supported} onChange={event => setName(event.target.value)}/>
        <button className="btn" disabled={!!busy || !state.supported || !name.trim()}>{t('Let it in')}</button></form>
    </div></Disclosure>
    {state.others.length > 0 && <ul className="divide-y" aria-label={t('Other agents that you have let in')}>{state.others.map(({ id, name: called, lastSeenAt, command, config }) => <li key={id} className="py-3 space-y-2">
      <div className="flex flex-wrap items-center gap-3"><div className="min-w-0 flex-1 basis-64"><strong className="break-words">{called}</strong><p className="muted">{lastSeenAt ? t('Connected, last seen at {time}', { time: stamp(lastSeenAt, locale) }) : t('Not there yet')}</p></div>
        {taking !== id && <button type="button" className="btn" disabled={!!busy} aria-label={t('End the access of {name}…', { name: called })} onClick={() => { setAsking(undefined); setTaking(id) }}>{t('End access…')}</button>}</div>
      {taking === id && <div role="group" aria-label={t('End the access of {name}?', { name: called })} className="warning rounded-lg p-3 space-y-2">
        <p>{t('It is refused from its next request on, also while it is running. Its permission for the memory ends too.')} {t('What you have put into its settings, you take out there yourself.')}</p>
        <div className="actions"><button type="button" className="btn" autoFocus disabled={!!busy} onClick={() => setTaking(undefined)}>{t('Cancel')}</button><button type="button" className="btn danger" disabled={!!busy} onClick={() => void remove(id, called)}>{t('End access')}</button></div></div>}
      <CopyText text={command}/>
      <Disclosure title={t('Lines for a JSON file')}><CopyText text={config}/></Disclosure>
    </li>)}</ul>}
  </article>
}
