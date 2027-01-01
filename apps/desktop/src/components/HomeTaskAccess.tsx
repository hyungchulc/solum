import { useEffect, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { LockKeyhole, LockKeyholeOpen, SlidersHorizontal } from 'lucide-react'
import type { Api } from '../api'
import { useI18n } from '../i18n'
import { useApi } from '../workspace'
import { Modal } from './ui'
import './homeTaskAccess.css'

type Preview = Awaited<ReturnType<Api['previewTaskAccess']>>
export type TaskAccess = NonNullable<Parameters<Api['askHome']>[0]['taskAccess']>

function ConfirmAccess({ close, allow }: { close: () => void; allow: (grant: TaskAccess) => void }) {
  const api = useApi(), { t } = useI18n()
  const [preview, setPreview] = useState<Preview | 'error'>()
  const [accepted, setAccepted] = useState(false)
  useEffect(() => {
    const controller = new AbortController()
    api.previewTaskAccess(controller.signal).then(scope => {
      if (!controller.signal.aborted) setPreview(scope)
    }, () => { if (!controller.signal.aborted) setPreview('error') })
    return () => controller.abort()
  }, [api])
  return createPortal(<Modal title={t('Turn on Full access?')} close={close}>
    {!preview ? <p role="status">{t('Checking…')}</p> : preview === 'error' ? <p role="alert">{t('Solum could not verify the Task recipients. Full access is off.')}</p>
      : !preview.available ? <p>{t('Full access needs the desktop app, automatic Task proposals and an available worker model. Private or local-only messages always stay outside Full access.')}</p>
      : <div className="grid gap-3">
        <p>{t('Start up to {count} workers per Task without asking again when you request research, analysis or writing in this Home window.', { count: preview.maxWorkers })}</p>
        <p>{t('Each worker gets your new message and its instructions. The chat model can combine their results. Only these models and accounts may receive them.')}</p>
        <ul className="max-h-32 overflow-auto break-words rounded-lg border p-2 text-sm" tabIndex={0}>
          {preview.recipients.map(({ model, place }) => <li key={model}>{place.name} · {model}</li>)}
        </ul>
        <p>{t('Text only. Tool and app permissions stay the same. Private messages, attachments, queued messages and existing proposals are excluded. Turn it off here or close this window to stop approving new Tasks.')}</p>
        <p>{t('Per Task, plan for up to {tokens} tokens and {cost}. Actual usage and cost may be higher.', { tokens: preview.budget.maxTokens, cost: 'USD ' + preview.budget.maxCostMicros / 1_000_000 })}</p>
        <label className="flex items-center gap-2">
          <input type="checkbox" checked={accepted} onChange={event => setAccepted(event.target.checked)} />
          {t('I accept these estimated limits.')}
        </label>
        <div className="flex flex-wrap justify-end gap-2">
          <button type="button" className="btn" onClick={close}>{t('Cancel')}</button>
          <button type="button" className="btn primary" disabled={!accepted} onClick={() => allow({ scopeDigest: preview.scopeDigest, acceptsSoftBudget: true })}>
            {t('Turn on Full access')}
          </button>
        </div>
      </div>}
  </Modal>, document.body)
}

export function HomeTaskAccess({ enabled, disabled, change }: { enabled: boolean; disabled: boolean; change: (grant?: TaskAccess) => void }) {
  const { t } = useI18n(), [open, setOpen] = useState(false)
  const Icon = enabled ? LockKeyholeOpen : LockKeyhole
  return <>
    <button type="button" className="btn home-task-access" aria-label={t('Full access')} aria-pressed={enabled}
      title={t(enabled ? 'Turn off Full access for future messages' : 'Turn on Full access?')} aria-haspopup={enabled ? undefined : 'dialog'} disabled={disabled}
      onClick={() => enabled ? change() : setOpen(true)}>
      <Icon aria-hidden="true" /><span>{t('Full access')}</span>
    </button>
    {open && <ConfirmAccess close={() => setOpen(false)} allow={grant => { if (!disabled) change(grant); setOpen(false) }} />}
  </>
}

/** When the pickers cannot fit beside the action buttons, keep all model choices in one dialog. */
export function ComposerModels({ name, children }: { name: string; children: ReactNode }) {
  const { t } = useI18n(), [open, setOpen] = useState(false)
  return <>
    <button type="button" className="btn compact-model-picker" aria-label={t('Answer model')} title={name}
      aria-haspopup="dialog" onClick={() => setOpen(true)}><SlidersHorizontal aria-hidden="true" /><span className="truncate">{name}</span></button>
    {open ? createPortal(<Modal title={t('Answer model')} close={() => setOpen(false)}>{children}</Modal>, document.body) : children}
  </>
}
