import { useEffect, useRef, useState } from 'react'
import { History, RotateCcw, Save, ShieldCheck, SlidersHorizontal } from 'lucide-react'
import { composeSystemHarness, HARNESS_MODEL_TARGETS } from '../../../../packages/core/src/harness/systemHarness'
import { api, type HarnessOverlayScope, type SystemHarnessOverlay, type SystemHarnessState } from '../api'
import { useI18n, type MessageKey } from '../i18n'
import { errorMessage } from './ui'

const modelLabels = ['Claude', 'Codex', 'Grok', 'Gemini', 'Cursor', 'Ollama', 'Solum Local']
const agentLabels: Record<string, MessageKey> = { default: 'Default agent', coding: 'Coding', research: 'Research' }
const layerLabels = { global: 'Global', model_overlay: 'Model Overlay', agent_overlay: 'Agent Overlay', provenance_boundary: 'Provenance Boundary' } as const

export function SystemHarnessSection({ initial, onSaved }: { initial?: SystemHarnessState; onSaved?: (state: SystemHarnessState) => void }) {
  const { t, locale } = useI18n()
  const [saved, setSaved] = useState(initial)
  const [draft, setDraft] = useState(initial)
  const [note, setNote] = useState('')
  const [scope, setScope] = useState<HarnessOverlayScope>('model')
  const [target, setTarget] = useState('claude')
  const [customTarget, setCustomTarget] = useState('')
  const [providerId, setProviderId] = useState('claude')
  const [agentId, setAgentId] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const lock = useRef(false)
  useEffect(() => {
    let active = true
    if (initial) { setSaved(initial); setDraft(initial) }
    else void api.getHarness().then(state => { if (active) { setSaved(state); setDraft(state) } }).catch(failure => { if (active) setError(errorMessage(failure)) })
    return () => { active = false }
  }, [initial])

  async function persist(version?: number) {
    if (!draft || lock.current) return
    lock.current = true; setBusy(true); setError('')
    try {
      const state = version === undefined
        ? await api.saveHarness({ globalContent: draft.globalContent, overlays: draft.overlays, note })
        : await api.rollbackHarness(version)
      setSaved(state); setDraft(state); setNote(''); onSaved?.(state)
    } catch (failure) { setError(errorMessage(failure)) }
    finally { lock.current = false; setBusy(false) }
  }

  const agentTargets = [...new Set(['default', 'coding', 'research', ...(draft?.overlays.filter(item => item.scope === 'agent').map(item => item.target) ?? [])])]
  const targetLabel = (value: string, kind = scope) => kind === 'model'
    ? modelLabels[HARNESS_MODEL_TARGETS.indexOf(value as typeof HARNESS_MODEL_TARGETS[number])] ?? value
    : Object.hasOwn(agentLabels, value) ? t(agentLabels[value]) : value
  const overlay = draft?.overlays.find(item => item.scope === scope && item.target === target)
  function editOverlay(patch: Partial<SystemHarnessOverlay>, overlayTarget = target) {
    setDraft(current => {
      if (!current) return current
      const existing = current.overlays.find(item => item.scope === scope && item.target === overlayTarget)
      const next: SystemHarnessOverlay = { id: `${scope}:${overlayTarget}`, scope, target: overlayTarget, label: targetLabel(overlayTarget), content: '', enabled: true,
        ...existing, ...patch, updatedAt: new Date().toISOString() }
      return { ...current, overlays: existing ? current.overlays.map(item => item.id === existing.id ? next : item) : [...current.overlays, next] }
    })
  }
  const dirty = !!draft && !!saved && (draft.globalContent !== saved.globalContent || JSON.stringify(draft.overlays) !== JSON.stringify(saved.overlays) || note !== '')
  const preview = draft && composeSystemHarness({ state: draft, providerId, ...(agentId && { agentId }) })

  return <section className="settings-group harness-section" aria-labelledby="harness-heading">
    <div className="harness-heading"><h3 id="harness-heading"><SlidersHorizontal aria-hidden="true"/>{t('System Harness')}</h3>{saved && <span className="chip">v{saved.currentVersion}</span>}</div>
    <p className="settings-hint">{t('Your standing instructions, shared across models. Save a version to apply your edits.')}</p>
    {error && <p role="alert">{t('Harness could not be updated.')} {error}</p>}
    {!draft ? <p role="status">{t(error ? 'Harness unavailable.' : 'Loading harness…')}</p> : <fieldset disabled={busy} className="harness-fields">
      <div className="settings-group-body harness-editor">
        <label htmlFor="harness-global">{t('Global System Harness')}</label>
        <textarea id="harness-global" className="field" rows={8} maxLength={100000} value={draft.globalContent} onChange={event => setDraft({ ...draft, globalContent: event.target.value })}/>
        <details className="harness-disclosure" open>
          <summary>{t('Per-model & per-agent overlays')}</summary>
          <div className="harness-controls">
            <label>{t('Overlay scope')}<select className="field" value={scope} onChange={event => { const next = event.target.value as HarnessOverlayScope; setScope(next); setTarget(next === 'model' ? 'claude' : 'default') }}>
              <option value="model">{t('Model overlays')}</option><option value="agent">{t('Agent overlays')}</option>
            </select></label>
            <label>{t('Overlay target')}<select className="field" value={target} onChange={event => setTarget(event.target.value)}>
              {(scope === 'model' ? HARNESS_MODEL_TARGETS : agentTargets).map(value => <option key={value} value={value}>{targetLabel(value)}</option>)}
            </select></label>
          </div>
          {scope === 'agent' && <div className="harness-controls">
            <label>{t('Custom agent target')}<input className="field" value={customTarget} maxLength={200} onChange={event => setCustomTarget(event.target.value)} placeholder="review"/></label>
            <button type="button" className="btn" disabled={!/^[a-zA-Z0-9][a-zA-Z0-9._:-]*$/.test(customTarget) || agentTargets.includes(customTarget) || draft.overlays.length >= 100} onClick={() => { editOverlay({}, customTarget); setTarget(customTarget); setCustomTarget('') }}>{t('Add agent overlay')}</button>
          </div>}
          <div className="harness-heading"><label htmlFor="harness-overlay-enabled">{t('Enable overlay')}</label><button id="harness-overlay-enabled" type="button" role="switch" className="mac-switch" aria-label={t('Enable overlay')} aria-checked={overlay?.enabled ?? true} onClick={() => editOverlay({ enabled: !(overlay?.enabled ?? true) })}><span/></button></div>
          <label htmlFor="harness-overlay-content">{t('Overlay instructions')}</label>
          <textarea id="harness-overlay-content" className="field" rows={4} maxLength={100000} value={overlay?.content ?? ''} onChange={event => editOverlay({ content: event.target.value })}/>
        </details>
        <label htmlFor="harness-note">{t('Version note (optional)')}</label>
        <input id="harness-note" className="field" maxLength={2000} value={note} onChange={event => setNote(event.target.value)}/>
        <div className="harness-actions"><span role="status">{t(busy ? 'Saving…' : dirty ? 'Unsaved changes' : 'Harness saved')}</span><button type="button" className="btn primary" disabled={!dirty} onClick={() => void persist()}><Save aria-hidden="true"/>{t('Save version')}</button></div>
      </div>
      {preview && <details className="settings-group-body harness-editor harness-disclosure" open>
        <summary>{t('Final Prompt Preview')}</summary>
        <p className="settings-hint">{t('Preview includes unsaved edits. The provenance boundary is always applied last.')}</p>
        <div className="harness-controls">
          <label>{t('Preview model')}<select className="field" value={providerId} onChange={event => setProviderId(event.target.value)}>{HARNESS_MODEL_TARGETS.map(value => <option key={value} value={value}>{targetLabel(value, 'model')}</option>)}</select></label>
          <label>{t('Preview agent')}<select className="field" value={agentId} onChange={event => setAgentId(event.target.value)}><option value="">{t('No agent overlay')}</option>{agentTargets.map(value => <option key={value} value={value}>{targetLabel(value, 'agent')}</option>)}</select></label>
        </div>
        <div className="harness-layers" aria-label={t('Active prompt layers')}>{preview.sections.map((section, index) => <span className="chip" key={`${section.id}-${index}`}>{section.id === 'provenance_boundary' && <ShieldCheck aria-hidden="true"/>}{t(layerLabels[section.id])}</span>)}</div>
        {providerId === 'solum-local' && <p className="settings-hint">{t('Solum Local records the harness version and returns reference data. It does not interpret custom instructions.')}</p>}
        <pre className="harness-preview" aria-label={t('Assembled prompt')} tabIndex={0}>{preview.finalPrompt}</pre>
      </details>}
      <details className="settings-group-body harness-editor harness-disclosure">
        <summary><History aria-hidden="true"/>{t('Version history')} <span className="muted">({saved?.versions.length ?? 0})</span></summary>
        <p className="settings-hint">{t('Restoring replaces your draft and creates a new version. Earlier versions stay in history.')}</p>
        <ol className="harness-history">{saved?.versions.map(version => <li key={version.version}>
          <div><strong>v{version.version}</strong><time dateTime={version.createdAt}>{new Date(version.createdAt).toLocaleString(locale)}</time>
            {version.note && <p>{version.note === 'Initial system harness' ? t('Initial system harness')
              : version.restoredFromVersion !== undefined && version.note === `Rolled back to v${version.restoredFromVersion}`
                ? t('Rolled back to v{version}', { version: version.restoredFromVersion }) : version.note}</p>}
            {version.restoredFromVersion !== undefined && <span className="chip">{t('Restored from v{version}', { version: version.restoredFromVersion })}</span>}
          </div>
          {version.version !== saved.currentVersion && <button type="button" className="btn" aria-label={t('Restore v{version}', { version: version.version })} onClick={() => void persist(version.version)}><RotateCcw aria-hidden="true"/>{t('Restore')}</button>}
        </li>)}</ol>
      </details>
    </fieldset>}
  </section>
}
