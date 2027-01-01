import { X } from 'lucide-react'
import { useId, useState } from 'react'
import type { Bootstrap } from '../api'
import { useI18n } from '../i18n'
import { useApi } from '../workspace'
import { Disclosure, errorMessage } from './ui'

const CHANGES = [
  { path: 'general.defaultLandingView', tab: 'general', id: 'settings-general-defaultLandingView', text: 'Solum now starts with the Dashboard.' },
  { path: 'models.reasoningEffort', tab: 'models', id: 'settings-models-reasoningEffort', text: 'Thinking is automatic now.' },
] as const

export function DefaultsNotice({ data, refresh, openSettings }: { data: Bootstrap; refresh: () => Promise<unknown>; openSettings: (tab: 'general' | 'models', place?: string) => void }) {
  const api = useApi(), { t } = useI18n(), id = useId()
  const [busy, setBusy] = useState(false), [problem, setProblem] = useState('')
  const notice = data.defaultsNotice
  if (!notice || !data.settings.general.onboardingCompleted) return null
  const changes = CHANGES.filter(change => notice.adopted.includes(change.path) && (change.tab === 'general'
    ? data.settings.general.defaultLandingView === 'Dashboard' : data.settings.models.reasoningEffort === 'auto'))

  // A daemon from before the update can still send offers for a model or a route.
  const choices = notice.offers.flatMap(({ path, from, to }) => {
    if (path === 'privacy.gateStrictness' && from === 'strict' && to === 'standard' && data.settings.privacy.gateStrictness === from) {
      return [{ path, label: `${t('Execution Gate strictness')}: ${t('Strict')} → ${t('Standard')}`,
        hint: t('Standard lets MCP agents ask to add records, run jobs or change the appearance.') }]
    }
    if (path === 'advanced.dataRetentionDays' && from === data.settings.advanced.dataRetentionDays && from > 0 && to === 0) {
      return [{ path, label: `${t('Delete captures after {days} days', { days: from })} → ${t('Keep all captures')}`, hint: '' }]
    }
    return []
  })
  if (!changes.length && !choices.length) return null

  async function answer(body: { accept?: string; keep?: string; close?: boolean }) {
    if (busy) return
    setBusy(true); setProblem('')
    try { await api.answerFirstDayDefaults(body); await refresh() }
    catch (failure) { setProblem(errorMessage(failure)) }
    finally { setBusy(false) }
  }

  return <section className="refresh-notice defaults-notice" aria-label={t('Defaults notice')} aria-busy={busy}>
    <div className="flex-1 min-w-0">
      <Disclosure title={t('Review updated defaults')}>
        {changes.map(change => <div className="defaults-row" key={change.path} role="group" aria-labelledby={id + change.path}>
          <span id={id + change.path}>{t(change.text)}</span>
          <button type="button" className="btn" disabled={busy} onClick={() => openSettings(change.tab, change.id)}>{t('Change it back here')}</button>
        </div>)}
        {choices.map(({ path, label, hint }) => <div key={path} className="defaults-row" role="group" aria-labelledby={id + path}>
          <div><strong id={id + path}>{label}</strong>{hint && <p className="muted">{hint}</p>}</div>
          <div className="defaults-actions">
            <button type="button" className="btn" disabled={busy} onClick={() => void answer({ keep: path })}>{t('Keep current')}</button>
            <button type="button" className="btn" disabled={busy} onClick={() => void answer({ accept: path })}>{t('Apply change')}</button>
          </div>
        </div>)}
      </Disclosure>
      {problem && <p role="alert">{problem}</p>}
    </div>
    <button type="button" className="icon" aria-label={t('Close')} title={t('Close')} disabled={busy} onClick={() => void answer({ close: true })}><X size={16} aria-hidden="true"/></button>
  </section>
}
