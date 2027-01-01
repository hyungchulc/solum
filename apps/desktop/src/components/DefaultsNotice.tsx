import { useState } from 'react'
import type { Bootstrap } from '../api'
import { useI18n } from '../i18n'
import { useApi } from '../workspace'
import { errorMessage } from './ui'

/** Where each change of the line leads, and the field it puts the focus on. */
const CHANGE: Record<string, { tab: 'general' | 'models'; id: string }> = {
  'general.defaultLandingView': { tab: 'general', id: 'settings-general-defaultLandingView' },
  'models.reasoningEffort': { tab: 'models', id: 'settings-models-reasoningEffort' },
}

/**
 * The line above the page for an older workspace that got the defaults of today: it names what changed and leads to it, and
 * for a setting about privacy, permissions or what is deleted it keeps the old value and asks. It comes once: answering or closing it
 * is written in the workspace.
 */
export function DefaultsNotice({ data, refresh, openSettings }: { data: Bootstrap; refresh: () => Promise<unknown>; openSettings: (tab: 'general' | 'models', place?: string) => void }) {
  const api = useApi(), { t } = useI18n()
  const [busy, setBusy] = useState(''), [problem, setProblem] = useState('')
  const notice = data.defaultsNotice
  if (!notice) return null
  const landing = notice.adopted.includes('general.defaultLandingView'), thinking = notice.adopted.includes('models.reasoningEffort')
  const shown = landing && thinking ? 'Solum now starts with the Dashboard, and thinking is automatic.'
    : landing ? 'Solum now starts with the Dashboard.' : thinking ? 'Thinking is automatic now.' : undefined
  const back = landing ? CHANGE['general.defaultLandingView']! : thinking ? CHANGE['models.reasoningEffort']! : undefined
  async function answer(key: string, body: { accept?: string; keep?: string; close?: boolean }) {
    if (busy) return
    setBusy(key); setProblem('')
    try { await api.answerFirstDayDefaults(body); await refresh() }
    catch (failure) { setProblem(errorMessage(failure)) }
    finally { setBusy('') }
  }
  const days = (value: unknown) => typeof value === 'number' && value > 0 ? t('Delete captures after {days} days', { days: String(value) }) : t('Keep all captures')
  const mode = (value: unknown) => t(value === 'manual' ? 'Manual' : value === 'quota' ? 'Quota' : value === 'auto_quota' ? 'Auto + Quota' : 'Auto')
  const provider = (value: unknown) => value === 'solum-local' ? t('Solum Local') : typeof value === 'string' && value ? value[0]!.toUpperCase() + value.slice(1) : String(value)
  const localTask = (value: unknown) => {
    const picked = value && typeof value === 'object' ? (value as Record<string, unknown>).local_private : undefined
    return picked === 'ollama' ? t('Ollama') : picked ? String(picked) : t('Default routing')
  }
  const describe = (offer: { path: string; from: unknown; to: unknown }) => {
    if (offer.path === 'privacy.gateStrictness') return `${t('Execution Gate strictness')}: ${t(offer.from === 'strict' ? 'Strict' : 'Standard')} → ${t(offer.to === 'strict' ? 'Strict' : 'Standard')}`
    if (offer.path === 'advanced.dataRetentionDays') return `${days(offer.from)} → ${days(offer.to)}`
    if (offer.path === 'models.routingMode') return `${t('Routing mode')}: ${mode(offer.from)} → ${mode(offer.to)}`
    if (offer.path === 'models.defaultProvider') return `${t('Default provider')}: ${provider(offer.from)} → ${provider(offer.to)}`
    if (offer.path === 'models.taskOverrides') return `${t('Local and private tasks')}: ${localTask(offer.from)} → ${localTask(offer.to)}`
    return offer.path
  }
  return <section className="refresh-notice defaults-notice" role="status" aria-label={t('Defaults notice')}>
    <div className="flex-1 min-w-0">
      {shown && <p><span>{t(shown)}</span> {back && <button type="button" className="btn" disabled={!!busy} onClick={() => openSettings(back.tab, back.id)}>{t('Change it back here')}</button>}</p>}
      {notice.offers.map(offer => <p key={offer.path}>
        <strong>{describe(offer)}</strong> <span>{t('New workspaces use another setting here. Take it over?')}</span>{' '}
        <button type="button" className="btn" disabled={!!busy} onClick={() => void answer('accept:' + offer.path, { accept: offer.path })}>{t('Take it over')}</button>
        <button type="button" className="btn" disabled={!!busy} onClick={() => void answer('keep:' + offer.path, { keep: offer.path })}>{t('Keep the old setting')}</button>
      </p>)}
      {problem && <p role="alert">{problem}</p>}
    </div>
    <button type="button" className="btn" disabled={!!busy} onClick={() => void answer('close', { close: true })}>{t('Close')}</button>
  </section>
}
