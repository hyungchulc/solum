import { useState } from 'react'
import type { Bootstrap, SavedWidget } from '../api'
import { useI18n } from '../i18n'
import { useApi } from '../workspace'
import { ChangeReceipt } from './ChangeReceipt'
import { useAction } from './ui'
import { WidgetView, type WidgetActs } from './WidgetView'

/** As many can be taken back here. The others can be in One DB, in the history of the task. */
const RECEIPTS = 3
type Change = Parameters<typeof ChangeReceipt>[0]['change']

/** A widget of the user's own on the first screen. What was checked off in it has its Undo below it, until the screen is left. */
export function WidgetCard({ made, models, failed, look, refresh, acts }: { made?: SavedWidget; models: Bootstrap['models']; failed: boolean; look: () => Promise<unknown>; refresh: () => Promise<unknown>; acts: Omit<WidgetActs, 'checkOff'> }) {
  const api = useApi(), { t } = useI18n(), { run, busy, error } = useAction(), [changes, setChanges] = useState<Change[]>([])
  const both = () => Promise.all([look(), refresh()])
  if (!made?.values) return <p className="muted" role="status">{t(failed ? 'This widget could not be read. Solum tries it again.' : 'Loading…')}</p>
  return <>
    <WidgetView values={made.values} models={models} busy={!!busy} acts={{ ...acts, checkOff: ({ id }) => run('check', async () => {
      // Someone else can have done it already. Then the list is read again all the same.
      try { const change = await api.checkOffInWidget(id); setChanges(last => [change, ...last].slice(0, RECEIPTS)) } finally { await both() }
    }) }}/>
    {error && <p role="alert">{error}</p>}
    {changes.map(change => <ChangeReceipt key={change.receiptId} change={change} onOpenRecord={id => void acts.open?.(id)} onUndone={both}/>)}
  </>
}
