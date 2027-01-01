import { ChevronDown, CircleHelp, RefreshCw } from 'lucide-react'
import { useEffect, useId, useRef, useState } from 'react'
import type { Api, Bootstrap, OnboardingConnections, SignInCheck } from '../api'
import { useI18n, type MessageKey } from '../i18n'
import { said } from '../i18n/said'
import { useApi } from '../workspace'
import { APPLE_MODEL } from '../../../../packages/core/src/models/modelsHere'
import { NOTE_TEXTS } from '../../../../packages/core/src/texts'
import { InstallAction, useAiInstallation } from './ConnectAi'
import { ModelPrograms } from './ModelPrograms'
import { brand, brandNameOf, MarkOfModel, programRowsByBrand, ProgramMark, type BrandId } from './ProgramBrand'
import { Disclosure, StatusPill, errorMessage } from './ui'
import { Group, Row } from './settingsParts'

type Cli = OnboardingConnections['clis'][number]
type Model = Bootstrap['models'][number]
type Refresh = () => Promise<void>
type Actions = ReturnType<typeof useAiInstallation>

// Only a mounted programs panel requests CLI status. Share the pending check across remounts
// and short visits to the same workspace. A check never starts an interactive sign-in.
const catalogs = new WeakMap<Api, {key: string; at: number; result: Promise<Cli[]>}>()
function readCatalog(api: Api, key: string, fresh: boolean) {
  const cached = catalogs.get(api)
  if (!fresh && cached?.key === key && Date.now() - cached.at < 30_000) return cached.result
  const result = api.onboardingSignIn().then(({ connections }) => connections.clis)
  catalogs.set(api, { key, at: Date.now(), result })
  void result.catch(() => { if (catalogs.get(api)?.result === result) catalogs.delete(api) })
  return result
}

function RefreshModel({ refresh }: { refresh: Refresh }) {
  const { t } = useI18n()
  const [busy, setBusy] = useState(false), [error, setError] = useState('')
  const check = async () => {
    setBusy(true); setError('')
    try { await refresh() } catch (failure) { setError(errorMessage(failure)) }
    finally { setBusy(false) }
  }
  return <><button type="button" className="btn" disabled={busy} onClick={() => void check()}>{t(busy ? 'Checking…' : 'Check again')}</button>
    {error && <p role="alert">{error}</p>}</>
}

function ProgramRow({ cli, brandId, showCommand, actions, checked, onChecked, models, pending }: {
  cli: Cli; brandId: BrandId; showCommand: boolean; actions: Actions; checked?: boolean; onChecked: (id: string) => Promise<SignInCheck | undefined>; models: Model[]; pending: boolean
}) {
  const { t, locale } = useI18n()
  const detailsId = useId()
  const [expanded, setExpanded] = useState(false), [checking, setChecking] = useState(false), [failure, setFailure] = useState('')
  const { id, installed, install, compatibility } = cli
  const signedIn = pending ? checked : cli.signedIn
  const isGrok = id === 'grok' || id === 'cursor-agent' && cli.name !== 'Cursor CLI' && cli.name !== 'Cursor'
  const canCheck = installed && !id.includes('/') && (isGrok || !!install?.signIn || cli.runnable || checked !== undefined)
  const canSignIn = installed && !pending && signedIn === false && compatibility !== 'incompatible' && !!install?.signIn
  const unknown = id === 'cursor-agent' && cli.name === id
  const name = unknown ? cli.command : showCommand ? `${brand(brandId).name} (${cli.command})` : brand(brandId).name
  const support = compatibility
  const unavailable = support === 'incompatible' || (!isGrok && !cli.runnable && !install?.signIn)
  const status: MessageKey = !installed ? 'Not installed' : (pending || checking) && canCheck ? 'Checking…'
    : unavailable ? 'Not supported' : signedIn === true ? 'Signed in' : signedIn === false ? 'Not signed in'
    : id.startsWith('opencode/') && cli.runnable ? 'Available' : canCheck ? 'Unknown' : 'Installed'
  const checkText = t(isGrok ? 'Check compatibility and sign-in' : 'Check sign-in')
  const unverified = canSignIn && install?.elsewhere
  const notes = new Set<string>()
  if (installed && (isGrok || unavailable || !cli.runnable || signedIn !== true) && cli.note && !models.some(model => model.note === cli.note)) notes.add(cli.note)
  if (cli.compatibilityNote) notes.add(cli.compatibilityNote)
  const details = !!notes.size || !!unverified || !!models.length
  const check = async () => {
    setChecking(true); setFailure('')
    try {
      const result = await onChecked(id)
      if (result && (result.signedIn !== true || result.compatibility === 'incompatible')) setExpanded(true)
    } catch (error) { setFailure(errorMessage(error)) }
    finally { setChecking(false) }
  }
  const detailLabel = t(unverified ? 'Publisher unverified' : models.some(model => model.learns) ? 'May learn from what you send' : 'Program details')
  return <li className="ai-program" aria-label={name}>
    <div className="ai-program-summary">
      <span className="program-name"><span className="ai-program-mark">{!unknown && <ProgramMark id={brandId} size={18}/>}</span><strong>{name}</strong></span>
      <StatusPill tone={status === 'Signed in' || status === 'Available' ? 'success' : status === 'Not signed in' || status === 'Not supported' ? 'warning' : 'neutral'}>{t(status)}</StatusPill>
      <span className="ai-program-actions">
        {install && (!installed || canSignIn) && <InstallAction {...{id,installed,install,actions}} compact/>}
        {canCheck && <button type="button" className="btn program-check" title={checkText} aria-label={checkText} disabled={pending || checking || actions.busy} onClick={() => void check()}><RefreshCw aria-hidden="true" size={15}/></button>}
        {installed && install?.page && <a href={install.page} className="program-help" title={t('Help')} aria-label={t('Help')} target="_blank" rel="noreferrer"><CircleHelp aria-hidden="true" size={16}/></a>}
        {details && <button className="program-more" type="button" title={detailLabel} aria-label={detailLabel} aria-controls={detailsId} aria-expanded={expanded} onClick={() => setExpanded(open => !open)}><ChevronDown aria-hidden="true" size={15}/></button>}
      </span>
    </div>
    {(unverified || models.some(model => model.learns)) && <p className="muted">{detailLabel}</p>}
    {details && <div className="ai-program-details" id={detailsId} hidden={!expanded}>
      {unverified && <p>{t('It is on this computer from elsewhere, so Solum has not checked who made it.')}</p>}
      {[...notes].map(note => <p className="muted" key={note}>{said(note,NOTE_TEXTS,locale)}</p>)}
      {!!models.length && <ul>{models.map(model => <li key={model.id}>{model.name}</li>)}</ul>}
      {[...new Set(models.map(model => model.note).filter(Boolean))].map(note => <p className="muted" key={note}>{said(note,NOTE_TEXTS,locale)}</p>)}
    </div>}
    {failure && <p role="alert">{failure}</p>}
  </li>
}

export function AiProgramsPanel({ data, refresh, showLocalInventory = false }: {
  data: Pick<Bootstrap, 'models' | 'workspaceKey'>; refresh?: Refresh; showLocalInventory?: boolean
}) {
  const api = useApi(), { t, locale } = useI18n()
  const [catalog, setCatalog] = useState<Cli[]>([]), [error, setError] = useState(''), [refreshing, setRefreshing] = useState(true)
  const [showPaths, setShowPaths] = useState(false)
  const request = useRef(0)
  const refreshModels = useRef(refresh)
  refreshModels.current = refresh
  const load = async (fresh: boolean) => {
    const mine = ++request.current
    setError('')
    setRefreshing(true)
    try {
      const clis = await readCatalog(api, data.workspaceKey, fresh)
      if (mine !== request.current) return
      setCatalog(clis)
      setRefreshing(false)
      if (fresh || clis.some(cli => cli.installed && cli.signedIn != null && data.models.find(model => model.id === cli.id)?.signedIn !== cli.signedIn))
        await refreshModels.current?.()
    } catch (failure) { if (mine === request.current) setError(errorMessage(failure)) }
    finally { if (mine === request.current) setRefreshing(false) }
  }
  const checkOne = async (id: string) => {
    const mine = request.current
    const result = await api.signIn(id)
    if (mine !== request.current) return
    catalogs.delete(api)
    // A version check can identify a different publisher and a different sign-in command.
    const cli = id === 'grok' || id === 'cursor-agent' ? (await api.onboarding()).connections.clis.find(row => row.id === id) : undefined
    if (mine !== request.current) return
    setCatalog(rows => {
      const row = cli ?? rows.find(row => row.id === id) ?? clis.get(id)
      if (!row) return rows
      return [...rows.filter(item => item.id !== id), { ...row, ...result }]
    })
    await refreshModels.current?.()
    return result
  }
  useEffect(() => {
    void load(false)
    return () => { ++request.current }
  }, [api, data.workspaceKey])
  const actions = useAiInstallation(catalog, () => void load(true), false)
  const source = data.models.filter(model => model.kind === 'cli' && !model.account)
  const byId = new Map(source.map(model => [model.id, model]))
  const clis = new Map(catalog.map(cli => [cli.id, cli]))
  for (const model of source) {
    const passive = clis.get(model.id)
    if (!passive) clis.set(model.id, {
      id: model.id, command: model.command ?? model.id, name: model.name,
      installed: model.installed ?? model.available, runnable: model.available,
      note: model.note, signedIn: model.signedIn ?? null, compatibility: model.compatibility,
    })
    else if (passive.name === passive.command && model.name !== model.command && model.compatibility) {
      clis.set(model.id, { ...passive, name: model.name, compatibility: model.compatibility })
    }
  }
  const rows = programRowsByBrand([...clis.values()].map(cli => ({...cli,available: cli.installed && cli.runnable})))
  const openCodeModels = source.filter(model => model.id.startsWith('opencode/') && model.available)
  const local = data.models.filter(model => model.id.startsWith('ollama/') && model.kind === 'local' && model.available)
  const apple = data.models.find(model => model.id === APPLE_MODEL)
  return <div className="ai-programs-panel">
    <Group title={t('Your AI programs')}>
      <ul className="ai-program-list">{rows.map(({brand:brandId,row}) =>
        <ProgramRow key={row.id + ':' + row.installed + ':' + (actions.state?.id === row.id && actions.state.step === 'done' ? actions.state.run : '')} cli={row} brandId={brandId} checked={byId.get(row.id)?.signedIn}
          showCommand={rows.some(other => other.brand === brandId && other.row.id !== row.id)}
          actions={actions} pending={refreshing} onChecked={checkOne} models={brandId==='opencode' ? openCodeModels : []}/>
      )}</ul>
      <div className="ai-program-footer">
        <button type="button" className="btn" disabled={refreshing || actions.busy} onClick={() => void load(true)}>{t(refreshing ? 'Checking…' : 'Check again')}</button>
        {actions.feedback}
        {error && <p role="alert">{error}</p>}
      </div>
    </Group>
    {apple && <Group title={t('The model of this Mac')}>
      <Row label={<span className="program-name"><MarkOfModel id={apple.id} name={apple.name} size={18}/>{brandNameOf(apple.id,apple.name)}</span>} hint={said(apple.note,NOTE_TEXTS,locale)}>
        <StatusPill tone={apple.available ? 'success' : 'neutral'}>{t(apple.available ? 'Available' : 'Unavailable')}</StatusPill>
        {refresh && <RefreshModel refresh={refresh}/>}
      </Row>
    </Group>}
    {showLocalInventory && !!local.length && <Group title={t('Local models in Ollama')}>{local.map(model =>
      <Row key={model.id} label={model.name}><StatusPill tone="success">{t('Available')}</StatusPill></Row>
    )}</Group>}
    <Disclosure title={t('Which program answers')} onOpen={open => { if (open) setShowPaths(true) }}>
      {showPaths && <ModelPrograms inline changed={refresh} unnamed={source.some(model=>model.id==='cursor-agent'&&model.installed&&model.name===model.id)}/>}
    </Disclosure>
  </div>
}
