import { useEffect, useRef, useState } from 'react'
import { Copy, Download, RefreshCw } from 'lucide-react'
import { privacySummaryLine, privacySummaryMarkdown, privacySummaryText, type PrivacyGroup, type PrivacySummary, type PrivacySummaryItem, type PrivacyTag, type PrivacyTextKey } from '../../../../packages/core/src/privacy/privacySummary'
import { SETTINGS_SECTIONS } from '../../../../packages/core/src/settings/settings'
import type { SettingsSection, SolumSettings } from '../api'
import { formatMoment, useI18n } from '../i18n'
import { useApi } from '../workspace'
import { saveFile } from '../desktopFiles'
import { Disclosure, errorMessage, StatusPill } from './ui'

const GROUPS: readonly PrivacyGroup[] = ['can-leave', 'on-this-computer', 'kept-for', 'never-sent']
const TONES: Record<PrivacyTag, 'success' | 'warning' | 'neutral'> = { local: 'success', leaves: 'warning', optional: 'neutral' }

/** Where a line can be changed: the tab of its setting, or else the one that shows more about it. `undefined` is the list of what was sent. */
export function privacyPlace({ setting, screen }: Pick<PrivacySummaryItem, 'setting' | 'screen'>): { tab?: SettingsSection; field?: string } | undefined {
  const [section, key] = setting?.split('.') ?? []
  if (SETTINGS_SECTIONS.includes(section as SettingsSection)) return { tab: section as SettingsSection, field: `settings-${section}-${key}` }
  if (!screen) return undefined
  return screen === 'whatLeaves' ? {} : { tab: screen === 'storage' ? 'advanced' : screen }
}

/** Made by solumd from how things are now, and again after each change of a setting. A copy is exactly what is shown. */
export function PrivacyOverview({ settings, open, openSent }: { settings: SolumSettings; open: (tab: SettingsSection, field?: string) => void; openSent?: () => void }) {
  const api = useApi()
  const { t, locale } = useI18n()
  const [summary, setSummary] = useState<PrivacySummary>()
  const [error, setError] = useState('')
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState(false)
  const pending = useRef<AbortController>(undefined)
  const load = async () => {
    pending.current?.abort()
    const mine = pending.current = new AbortController()
    setBusy(true); setError(''); setNote('')
    try {
      const answer = await api.privacyOverview(mine.signal)
      if (pending.current === mine) setSummary(answer.summary)
    } catch (failure) {
      // What was true before may not be true any more.
      if (pending.current === mine) { setSummary(undefined); setError(errorMessage(failure)) }
    } finally { if (pending.current === mine) { pending.current = undefined; setBusy(false) } }
  }
  useEffect(() => { void load(); return () => { pending.current?.abort(); pending.current = undefined } }, [settings])

  const text = (key: PrivacyTextKey) => privacySummaryText(key, locale)
  const save = async (made: PrivacySummary,trusted:boolean) => {
    const name = `solum-privacy-${made.generatedAt.slice(0, 10)}.md`
    try { const saved=await saveFile(api,name,new Blob([privacySummaryMarkdown(made,locale)],{type:'text/markdown;charset=utf-8'}),trusted)
      if(saved)setNote(t('{name} should be in your downloads now. If it is not, copy it instead.',{name:saved}))
    } catch(failure){setError(errorMessage(failure))}
  }
  const copy = async (made: PrivacySummary) => {
    try { await navigator.clipboard.writeText(privacySummaryMarkdown(made, locale)); setNote(t('Copied')) } catch { setNote(t('It could not be copied. Save it as a file instead.')) }
  }
  const change = (item: PrivacySummaryItem) => {
    const place = privacyPlace(item)
    if (!place || (!place.tab && !openSent)) return null
    const does = t(place.field ? 'Configure' : 'Open')
    // Each button says what it is for, because a list of the same words helps nobody who cannot see the line beside it.
    return <button type="button" className="btn justify-self-end" aria-label={`${does}: ${privacySummaryLine(item, locale)}`} onClick={() => place.tab ? open(place.tab, place.field) : openSent!()}>{does}</button>
  }

  return <div className="space-y-3 p-4">
    {error && <p role="alert">{error}</p>}
    {!summary ? !error && <p role="status">{t('Loading…')}</p> : <>
      <p className="flex flex-wrap items-center gap-2">{(['leaves', 'optional', 'local'] as const).map(tag => <StatusPill key={tag} tone={TONES[tag]}>{text(`tag.${tag}`)}: {summary.counts[tag]}</StatusPill>)}
        <span className="muted">{t('As of {time}', { time: formatMoment(locale, summary.generatedAt) })}</span></p>
      {GROUPS.map(group => {
        const items = summary.items.filter(item => item.group === group)
        return !!items.length && <Disclosure key={group} title={text(`section.${group}`)} defaultOpen={group === 'can-leave'}>
          <ul className="grid grid-cols-[auto_minmax(0,1fr)_auto] gap-x-2 divide-y divide-[var(--separator)]" aria-label={text(`section.${group}`)}>{items.map(item => <li key={item.id} className="py-2 col-span-full grid grid-cols-subgrid items-start justify-items-start">
            <StatusPill tone={TONES[item.tag]}>{text(`tag.${item.tag}`)}</StatusPill><span className="max-w-full break-words">{privacySummaryLine(item, locale)}</span>{change(item)}
          </li>)}</ul></Disclosure>
      })}
    </>}
    <div className="flex flex-wrap gap-2">
      {summary && <><button type="button" className="btn" onClick={() => void copy(summary)}><Copy/>{t('Copy')}</button><button type="button" className="btn" onClick={event => void save(summary,event.nativeEvent.isTrusted)}><Download/>{t('Save as a file')}</button></>}
      <button type="button" className="btn" aria-disabled={busy} onClick={() => { if (!busy) void load() }}><RefreshCw/>{t('Refresh')}</button>
    </div>
    <p role="status">{note}</p>
  </div>
}
