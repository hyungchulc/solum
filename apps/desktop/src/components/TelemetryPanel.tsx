import { useEffect, useRef, useState } from 'react'
import { ExternalLink, RefreshCw } from 'lucide-react'
import type { TelemetryPreview } from '../../../../packages/core/src/telemetry/payload'
import { formatMoment, useI18n } from '../i18n'
import { useApi } from '../workspace'
import { Row } from './settingsParts'
import { errorMessage, StatusPill } from './ui'

/** The public "What Solum collects" page, in English and Korean. */
const COLLECT_EN = 'https://solum.sh/docs/collect/'
const COLLECT_KO = 'https://solum.sh/ko/docs/collect/'

const json = (value: unknown) => JSON.stringify(value, null, 2)

/**
 * Settings → Privacy & Security → Anonymous usage (issue 170, Slice 3): the local telemetry gate, the explicit consent
 * switch and its crash-summary option, the exact next and last payloads as JSON, the send history, the install ID
 * reset and the link to the public field list. This version sends no usage data and no crash reports (`transport: "none"`).
 */
export function TelemetryPanel({ shareSetting, changed }: { shareSetting?: boolean; changed?: () => void | Promise<void> }) {
  const api = useApi()
  const { t, locale } = useI18n()
  const [preview, setPreview] = useState<TelemetryPreview>()
  const [error, setError] = useState('')
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState(false)
  const pending = useRef<AbortController>(undefined)

  const load = async () => {
    pending.current?.abort()
    const mine = pending.current = new AbortController()
    setBusy(true); setError('')
    try {
      const answer = await api.telemetry(mine.signal)
      if (pending.current === mine) setPreview(answer)
    } catch (failure) {
      // What was true before may not be true any more.
      if (pending.current === mine) { setPreview(undefined); setError(errorMessage(failure)) }
    } finally { if (pending.current === mine) { pending.current = undefined; setBusy(false) } }
  }
  useEffect(() => { void load(); return () => { pending.current?.abort(); pending.current = undefined } }, [shareSetting])

  async function apply(action: () => Promise<TelemetryPreview>, options: { note?: string; refresh?: boolean } = {}) {
    if (busy) return
    setBusy(true); setError(''); setNote('')
    try {
      const answer = await action()
      setPreview(answer)
      if (options.note) setNote(options.note)
      if (options.refresh) void Promise.resolve(changed?.()).catch(() => {})
    } catch (failure) {
      setError(errorMessage(failure))
    } finally { setBusy(false) }
  }
  const toggleShare = (on: boolean) => {
    if (!preview) return
    void apply(() => on
      ? api.saveTelemetryConsent({ share: true, crash: preview.consent.crash, termsVersion: preview.schema.termsVersion })
      : api.saveTelemetryConsent({ share: false }), { refresh: true })
  }
  const toggleCrash = (on: boolean) => {
    if (!preview) return
    void apply(() => api.saveTelemetryConsent({ share: true, crash: on, termsVersion: preview.schema.termsVersion }), { refresh: true })
  }
  const resetId = () => void apply(() => api.resetTelemetryInstallId(), { note: t('A new install ID was made.') })

  return <div className="space-y-3 p-3">
    {error && <p role="alert">{error}</p>}
    {!preview ? !error && <p>{t('Loading…')}</p> : <>
      <p className="flex flex-wrap items-center gap-2">
        <StatusPill tone={preview.allowed ? 'warning' : 'neutral'}>{t(preview.allowed ? 'Sharing is on (preview only)' : 'Sharing is off')}</StatusPill>
        <code>{`transport: "${preview.transport}"`}</code>
      </p>
      <p>{t('This version sends no usage data and no crash reports.')}</p>
      <Row label={t('Share anonymous usage data')} hint={t('Off unless you opt in. This records your consent to field list version {version}.', { version: preview.schema.termsVersion })}>
        <button type="button" role="switch" className="mac-switch" aria-label={t('Share anonymous usage data')} aria-checked={preview.consent.share} disabled={busy} onClick={() => toggleShare(!preview.consent.share)}><span/></button>
      </Row>
      <p className="muted">{preview.consent.share && preview.consent.termsVersion === preview.schema.termsVersion
        ? t('Consented to field list version {version}', { version: preview.schema.termsVersion })
        : t('Not consented to field list version {version}', { version: preview.schema.termsVersion })}</p>
      <Row label={t('Include crash summaries')} hint={t('Only while sharing is on.')}>
        <button type="button" role="switch" className="mac-switch" aria-label={t('Include crash summaries')} aria-checked={preview.consent.crash} disabled={busy || !preview.consent.share} onClick={() => toggleCrash(!preview.consent.crash)}><span/></button>
      </Row>
      <Row label={t('Install ID')} hint={t('A random ID made only after you opt in. A reset replaces it with a new random ID while sharing is on.')}>
        <div className="flex flex-wrap items-center gap-2">
          <code className="text-xs break-all">{preview.next?.installId ?? t('None')}</code>
          <button type="button" className="btn" disabled={busy || !preview.allowed} onClick={resetId}>{t('Reset install ID')}</button>
        </div>
      </Row>
      <h4>{t('Next payload (preview)')}</h4>
      {preview.next
        ? <pre className="whitespace-pre-wrap break-all max-h-64 overflow-auto text-xs" tabIndex={0} aria-label={t('Next payload (preview)')}>{json(preview.next)}</pre>
        : <p className="muted">{t('No payload is built while sharing is off.')}</p>}
      <h4>{t('Last sent payload')}</h4>
      {preview.last
        ? <pre className="whitespace-pre-wrap break-all max-h-64 overflow-auto text-xs" tabIndex={0} aria-label={t('Last sent payload')}>{json(preview.last)}</pre>
        : <p className="muted">{t('Nothing has been sent yet.')}</p>}
      <h4>{t('Send history')}</h4>
      {preview.history.length ? <ul className="divide-y divide-[var(--separator)]" aria-label={t('Send history')}>
        {preview.history.map((entry, index) => <li key={`${entry.at}-${index}`} className="py-1">
          <details><summary><time dateTime={entry.at}>{formatMoment(locale, entry.at)}</time></summary>
            <pre className="whitespace-pre-wrap break-all max-h-64 overflow-auto text-xs" tabIndex={0}>{json(entry.payload)}</pre></details>
        </li>)}
      </ul> : <p className="muted">{t('Nothing has been sent yet.')}</p>}
      <p className="flex flex-wrap items-center gap-2">
        <a className="inline-flex items-center gap-1 text-accent hover:underline" href={COLLECT_EN} target="_blank" rel="noreferrer">{t('What Solum collects (English)')}<ExternalLink/></a>
        <a className="inline-flex items-center gap-1 text-accent hover:underline" href={COLLECT_KO} target="_blank" rel="noreferrer">{t('What Solum collects (Korean)')}<ExternalLink/></a>
      </p>
      <div className="flex flex-wrap gap-2">
        <button type="button" className="btn" aria-disabled={busy} onClick={() => { if (!busy) void load() }}><RefreshCw/>{t('Refresh')}</button>
      </div>
    </>}
    {note && <p role="status">{note}</p>}
  </div>
}
