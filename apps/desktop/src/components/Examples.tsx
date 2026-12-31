import { useState } from 'react'
import type { Bootstrap } from '../api'
import { isExampleRecord } from '../../../../packages/core/src/db/exampleRecord'
import { useI18n } from '../i18n'
import { useApi } from '../workspace'
import { errorMessage } from './ui'

/** The visible mark of an example that nobody has changed yet, in every view. */
export function ExampleBadge() {
  const { t } = useI18n()
  return <span className="chip example-badge" title={t('Example')}>{t('Example')}</span>
}

export const isExample = isExampleRecord

/**
 * The line on top while the examples of a new workspace are there: says what they are and removes them together with
 * one press and Undo. With the first record of the person's own it asks once whether they can go. A changed example
 * is the person's own and is not counted here.
 */
export function ExampleNotice({ data, refresh }: { data: Bootstrap; refresh: () => Promise<unknown> }) {
  const api = useApi()
  const { t } = useI18n()
  const [busy, setBusy] = useState('')
  const [problem, setProblem] = useState('')
  const [undo, setUndo] = useState<{ token: string; removed: number }>()
  const info = data.examples
  const count = info?.count ?? 0
  if (!count && !undo) return null
  async function act(key: string, work: () => Promise<unknown>) {
    if (busy) return
    setBusy(key); setProblem('')
    try {
      await work()
      await refresh()
    } catch (error) {
      setProblem(errorMessage(error))
    } finally {
      setBusy('')
    }
  }
  const remove = () => act('remove', async () => {
    const done = await api.removeExamples()
    if (done.undo) setUndo({ token: done.undo, removed: done.removed })
  })
  return <div className="refresh-notice example-notice" role="status">
    {count > 0 && (info?.ask ? <>
      <span>{t('You have your own records now. Can the examples go?')}</span>
      <button type="button" className="btn" disabled={!!busy} onClick={() => void remove()}>{t('Remove examples')}</button>
      <button type="button" className="btn" disabled={!!busy} onClick={() => void act('keep', async () => { await api.keepExamples() })}>{t('Keep examples')}</button>
    </> : <>
      <span>{t('These are examples. Remove them')}</span>
      <button type="button" className="btn" disabled={!!busy} onClick={() => void remove()}>{t('Remove examples')}</button>
    </>)}
    {undo && <><span>{t('Examples removed.')}</span>
      <button type="button" className="btn" disabled={!!busy} onClick={() => void act('undo', async () => { await api.undoExamples(undo.token); setUndo(undefined) })}>{t('Undo')}</button></>}
    {problem && <span role="alert">{problem}</span>}
  </div>
}
