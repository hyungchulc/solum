import { useState } from 'react'
import type { SolumSettings } from '../api'
import { useI18n, type MessageKey } from '../i18n'
import { shownKeys, type ShortcutId } from '../shortcuts'

const tips = [
  { text: 'Press {keys} to go to any view, chat, record or page, and to run commands.', keys: 'palette' },
  { text: 'Press {keys} from any view to write down a note or a task.', keys: 'quickCapture' },
  { text: 'Without a model, Solum looks through your notes on this computer. How to ask Claude, Codex or a model in Ollama is in Help, under “Connect a model”.' },
  { text: 'The question mark at the top explains the view that you are in. Press {keys} for all keyboard shortcuts.', keys: 'help' },
] as const satisfies readonly { text: MessageKey; keys?: ShortcutId }[]

/** A line at the top of Home. It takes no focus and covers nothing, and goes when the user is done with it. */
export function Tips({ general, done }: { general: SolumSettings['general']; done: () => void }) {
  const { t } = useI18n()
  const [at, setAt] = useState(0)
  const tip = tips[at], last = at === tips.length - 1
  return <section className="refresh-notice" aria-label={t('Tips')}>
    <span aria-live="polite"><span className="muted">{t('{step} of {steps}', { step: at + 1, steps: tips.length })}</span> {t(tip.text, 'keys' in tip ? { keys: shownKeys(tip.keys, general)[0] } : {})}</span>
    {at > 0 && <button type="button" className="btn" onClick={() => setAt(at - 1)}>{t('Back')}</button>}
    {!last && <button type="button" className="btn" onClick={() => setAt(at + 1)}>{t('Next tip')}</button>}
    <button type="button" className="btn" onClick={done}>{t(last ? 'Done' : 'Skip the tips')}</button>
  </section>
}
