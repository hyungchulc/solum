import { Check, Minus, Undo2 } from 'lucide-react'
import type { ReactNode } from 'react'
import { useI18n } from '../i18n'

/** One thing that Solum has done for a message: what it is, one line about it below, and at the end what takes it back. With `over`, it is not so any more. */
export function DoneCard({ label, title, line, over = false, open, undo, failure, children }: {
  /** What kind of card this is, for a screen reader. */
  label: string
  title: string
  line?: ReactNode
  over?: boolean
  open?: () => void
  undo?: { busy: boolean; run: () => void }
  failure?: string
  children?: ReactNode
}) {
  const { t, locale } = useI18n()
  return <div className="done-card" role="group" aria-label={label} data-over={over || undefined} lang={locale}>
    {over ? <Minus/> : <Check/>}
    <div>
      {open ? <button type="button" className="done-card-title" onClick={open}>{title}</button> : <p className="done-card-title">{title}</p>}
      {line && <p className="muted" role={over ? 'status' : undefined}>{line}</p>}
      {children}
      {failure && <p role="alert">{failure}</p>}
    </div>
    {undo && <button type="button" className="btn quiet" disabled={undo.busy} aria-label={t('Undo: {what}', { what: title })} onClick={undo.run}><Undo2/>{t('Undo')}</button>}
  </div>
}
