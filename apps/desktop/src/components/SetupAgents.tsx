import { useEffect, useState } from 'react'
import { Cloud, Laptop } from 'lucide-react'
import type { InboxKind, OnboardingConnections } from '../api'
import { useI18n } from '../i18n'
import { useApi } from '../workspace'
import { NewToken, TokenEnd } from './AgentToken'
import { LocalAgents } from './LocalAgents'
import { Disclosure, StatusPill, useAction, type ViewProps } from './ui'

type Agent = OnboardingConnections['agents'][number]

function offered(agent: Agent): agent is Agent & {id: InboxKind} {
  return agent.available && (agent.id === 'pickle' || agent.id === 'muse' || agent.id === 'other')
}

export function SetupAgents({data, refresh, found, active, onBusy}: ViewProps & {
  active: boolean
  found?: OnboardingConnections
  onBusy: (locked: boolean) => void
}) {
  const { t } = useI18n()
  const api = useApi()
  const [localOpened, setLocalOpened] = useState(false)
  const [localBusy, setLocalBusy] = useState(false)
  const [selected, setSelected] = useState<InboxKind>()
  const [customName, setCustomName] = useState('')
  const [days, setDays] = useState(0)
  const [registered, setRegistered] = useState<InboxKind[]>([])
  const [secret, setSecret] = useState<{name: string; token: string}>()
  const { busy, error, run, clear } = useAction()
  const choices = found?.agents.filter(offered) ?? []
  const picked = choices.find(agent => agent.id === selected)
  const name = picked?.id === 'other' ? customName.trim() : picked?.name
  const locked = localBusy || !!busy || !!secret
  useEffect(() => onBusy(locked), [locked, onBusy])

  const add = () => {
    if (!picked || !name || locked) return
    void run('agent', async () => {
      const {token} = await api.addInboxAgent(picked.id, name, {days})
      setRegistered(previous => [...previous, picked.id])
      setSecret({name, token})
      setSelected(undefined)
      setCustomName('')
    })
  }

  return <section className="setup-agents setup-group" aria-label={t('External Agents')}>
    <p className="muted">{t('Register an agent now or add it later in Connections.')}</p>
    <Disclosure title={t('Let other AI programs use your Solum')} onOpen={open => { if (open) setLocalOpened(true) }}>
      {localOpened && <LocalAgents active={active} enabled={data.settings.connections.mcpServerEnabled} workspaceKey={data.workspaceKey} refresh={refresh} onBusy={setLocalBusy}/>}
    </Disclosure>
    {!!choices.length && <>
      <h3>{t('Cloud agents')}</h3>
      <div className="setup-provider-grid">
        {choices.map(agent => {
          const configured = agent.configured || registered.includes(agent.id)
          const status = agent.connected ? 'Checks in'
            : agent.status === 'seen-before' ? 'No check-in lately'
            : agent.previouslySeen ? 'Previously seen (inbox closed)'
            : agent.status === 'no-token' ? 'No good token'
            : configured ? 'Configured, not seen' : 'Not connected'
          return <button key={agent.id} type="button" className="setup-provider setup-agent" aria-expanded={agent.id === selected}
            disabled={locked || (configured && agent.id !== 'other')}
            onClick={() => { clear(); setSelected(agent.id === selected ? undefined : agent.id) }}>
            {agent.id === 'other' ? <Laptop aria-hidden="true"/> : <Cloud aria-hidden="true"/>}
            <span className="setup-provider-content">
              <strong>{agent.name}</strong><StatusPill tone={agent.connected ? 'success' : 'neutral'}>{t(status)}</StatusPill>
            </span>
          </button>
        })}
      </div>
    </>}
    {picked && <div role="group" aria-label={picked.name} className="setup-register space-y-3">
      <p>{t('Creating a token registers this agent immediately. Finish the connection in Connections after setup.')}</p>
      {picked.id === 'other' && <p className="muted">{t('For a second Pickle or Muse, or your own agent that can use HTTPS or MCP. Creating a token registers the agent, but does not make a connection or send any task.')}</p>}
      {picked.id === 'other' && <label>{t('Name of the agent')}<input type="text" className="field" maxLength={60} value={customName} disabled={!!busy} onChange={event => setCustomName(event.target.value)}/></label>}
      <TokenEnd days={days} choose={setDays} busy={!!busy}/>
      <div className="actions">
        <button type="button" className="btn" disabled={!!busy} onClick={() => setSelected(undefined)}>{t('Cancel')}</button>
        <button type="button" className="btn" disabled={locked || !name} onClick={add}>{t('Create agent token')}</button>
      </div>
      {error && <p role="alert">{error}</p>}
    </div>}
    {secret && <div className="space-y-2">
      <NewToken agent={secret} token={secret.token} forget={() => setSecret(undefined)}/>
      <button type="button" className="btn" onClick={() => setSecret(undefined)}>{t('Hide token')}</button>
    </div>}
    {!!found?.agents.some(agent => !agent.available) && <Disclosure title={t('Not available yet')}>
      {found.agents.filter(agent => !agent.available).map(agent => <p key={agent.id} className="muted">
        {t(agent.id === 'grok-bot' ? 'Setup does not offer a Grok Bot connection, and it does not show the address of this Solum as one to use.'
          : agent.id === 'dots' ? 'Solum has no Dots connection yet, and it does not sign in to ChatGPT.' : 'Not available yet')}
      </p>)}
    </Disclosure>}
  </section>
}
