import { useState } from 'react'
import { ShieldCheck } from 'lucide-react'
import type { Api } from '../api'
import { useI18n } from '../i18n'
import type { useCanonicalHome } from '../useCanonicalHome'
import { useApi } from '../workspace'
import { HiddenKinds } from './PrivateModeTry'
import { useAction } from './ui'

type Canonical = ReturnType<typeof useCanonicalHome>

/** Where private mode is on for what is written now. It can only be more than the settings say. */
export const privateNow = ({ snapshot, draft }: Pick<Canonical, 'snapshot' | 'draft'>): 'settings' | 'conversation' | 'message' | undefined => snapshot?.privateMode ?? (draft.privateMode ? 'message' : undefined)

/** Private mode for the message that is written. While it is on anyway, for the conversation or everywhere, there is nothing to switch here. */
export function PrivateModeButton({ canonical, disabled }: { canonical: Canonical; disabled: boolean }) {
  const { t } = useI18n(), now = privateNow(canonical), more = now === 'settings' || now === 'conversation'
  const title = t(now === 'settings' ? 'Private mode is on in the settings, for everything.' : now === 'conversation' ? 'Private mode is on for this conversation.' : 'Private mode for this message')
  return <button type="button" className={'btn !px-2' + (now ? ' text-accent' : '')} aria-pressed={!!now} disabled={disabled || more} title={title} aria-label={t('Private mode for this message')}
    onClick={() => canonical.editDraft(current => ({ privateMode: current.privateMode ? undefined : true }))}><ShieldCheck/></button>
}

/** What private mode does with this message, and the way to keep it on. Nothing while it is off. */
export function PrivateModeNote({ canonical }: { canonical: Canonical }) {
  const api = useApi(), { t } = useI18n(), { busy, error, run } = useAction(), now = privateNow(canonical), text = canonical.draft.value
  const [shown, setShown] = useState<{ of: string } & Awaited<ReturnType<Api['tryPrivateMode']>>>()
  if (!now) return null
  const keep = (on: boolean) => void run('keep', async () => {
    await api.setHomePrivateMode(on)
    // The conversation has it now, so the next message does not depend on this one.
    if (on) canonical.editDraft({ privateMode: undefined })
    await canonical.look()
  })
  return <div className="private-mode-note muted">
    <p>{t(now === 'settings' ? 'Private mode is on in the settings, for everything.' : now === 'conversation' ? 'Private mode is on for this conversation.' : 'This message goes out in private mode. What is taken out of it stays out of later messages too.')}
      {' '}<button type="button" className="btn" disabled={!!busy || !text.trim()} onClick={() => void run('try', async () => setShown({ of: text, ...await api.tryPrivateMode(text) }))}>{t('Show what would be sent')}</button>
      {now === 'message' && <> <button type="button" className="btn" disabled={!!busy} onClick={() => keep(true)}>{t('Keep it on for this conversation')}</button></>}
      {now === 'conversation' && <> <button type="button" className="btn" disabled={!!busy} onClick={() => keep(false)}>{t('Switch it off for this conversation')}</button></>}</p>
    {error && <p role="alert">{error}</p>}
    {shown?.of === text && <div role="status"><pre className="whitespace-pre-wrap break-words max-h-40 overflow-auto">{shown.text}</pre>
      <p>{Object.keys(shown.counts).length ? <>{t('Taken out:')} <HiddenKinds kinds={shown.counts}/></> : t('Nothing in it was recognized, so it would go out as it is.')} {t('The same is taken out of what goes along with it, such as earlier messages and notes.')}</p></div>}
  </div>
}
