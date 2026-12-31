import { useState } from 'react'
import type { HiddenKind } from '../api'
import { formatNumber, useI18n, type MessageKey } from '../i18n'
import { useApi } from '../workspace'
import { useAction } from './ui'

export const HIDDEN_KINDS: Record<HiddenKind, MessageKey> = { person: 'names', place: 'addresses', birth: 'dates of birth', email: 'email addresses', phone: 'phone numbers', card: 'card numbers', id: 'ID numbers', secret: 'keys and passwords' }

/** Such as "names 2 · phone numbers 1". */
export function HiddenKinds({ kinds }: { kinds: Partial<Record<HiddenKind, number>> }) {
  const { t, locale } = useI18n()
  return <>{(Object.keys(HIDDEN_KINDS) as HiddenKind[]).filter(kind => kinds[kind]).map(kind => `${t(HIDDEN_KINDS[kind])} ${formatNumber(locale, kinds[kind]!)}`).join(' · ')}</>
}

/** What a model elsewhere would get instead of a text. Only solumd on this computer looks at it. */
export function PrivateModeTry() {
  const api = useApi(), { t } = useI18n(), { busy, error, run } = useAction()
  const [text, setText] = useState(''), [result, setResult] = useState<{ text: string; counts: Partial<Record<HiddenKind, number>> }>()
  return <div className="settings-list"><h4>{t('Try it')}</h4>
    <textarea className="field" rows={3} maxLength={20_000} aria-label={t('A text to try')} placeholder={t('A text to try')} value={text} onChange={event => { setText(event.target.value); setResult(undefined) }}/>
    <div className="actions !justify-start mt-2"><button type="button" className="btn" disabled={!!busy || !text.trim()} onClick={() => void run('try', async () => setResult(await api.tryPrivateMode(text)))}>{t('Show what would be sent')}</button></div>
    {error && <p role="alert">{error}</p>}
    {result && <div role="status"><pre className="whitespace-pre-wrap break-words max-h-60 overflow-auto">{result.text}</pre>
      <p className="muted">{Object.keys(result.counts).length ? <>{t('Taken out:')} <HiddenKinds kinds={result.counts}/></> : t('Nothing in it was recognized, so it would go out as it is.')}</p></div>}
  </div>
}
