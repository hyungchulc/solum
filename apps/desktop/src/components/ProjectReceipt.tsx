import { useEffect, useRef, useState } from 'react'
import { Undo2 } from 'lucide-react'
import type { Bootstrap, ToolStep } from '../api'
import { useI18n } from '../i18n'
import { useApi } from '../workspace'
import { errorMessage } from './ui'

type Kept = NonNullable<ToolStep['project']>

/** Which project a message of the chat belongs to. "Undo" takes the message out again, and another project can be chosen in its place. */
function ProjectReceipt({ kept, records, visible, onOpenRecord }: { kept: Kept; records?: Bootstrap['records']; visible: boolean; onOpenRecord?: (id: string) => Promise<unknown> | void }) {
  const { t } = useI18n(), api = useApi()
  /** What solumd said last, until the chat itself says it. */
  const [placed, setPlaced] = useState<{ for: Kept; now: Kept; removed: boolean }>()
  const [gone, setGone] = useState(''), [busy, setBusy] = useState(false), [failure, setFailure] = useState('')
  const alive = useRef(true)
  const now = placed && JSON.stringify(placed.for) === JSON.stringify(kept) ? placed.now : kept
  const removed = !!placed?.removed && !now.id
  const record = records?.find(({ id }) => id === now.id), title = record?.title ?? now.title, unknown = !!records && visible && !!now.id && !record
  useEffect(() => { alive.current = true; return () => { alive.current = false } }, [])
  // The list of the records can be a moment behind, so it alone does not say that a project is gone.
  useEffect(() => {
    if (!unknown || !now.id) return
    let here = true
    api.project(now.id).then(() => { if (here) setGone('') }, error => { if (here && (error as { status?: number }).status === 404) setGone(now.id!) })
    return () => { here = false }
  }, [api, unknown, now.id])
  const place = async (id: string | null) => {
    setBusy(true); setFailure('')
    try {
      const { project, removed } = await api.placeInProject(now.receiptId, id)
      if (alive.current) setPlaced({ for: kept, now: project, removed })
    } catch (error) { if (alive.current) setFailure(errorMessage(error)) } finally { if (alive.current) setBusy(false) }
  }
  const others = records?.filter(({ id, type, status }) => type === 'project' && status !== 'archived' && id !== now.id) ?? []
  const label = t(now.id ? 'Move to another project' : 'Put it in a project')
  return <div className="flex flex-wrap items-center gap-2" role="group" aria-label={t('Project')}>
    {now.id ? unknown && gone === now.id ? <span role="status" className="muted">{t('The project “{title}” is not there any more.', { title })}</span> : <>
      <span className="muted">{t(now.made ? 'New project' : 'Project')}</span>
      {onOpenRecord && record ? <button type="button" className="btn min-w-0" onClick={() => void onOpenRecord(record.id)}><span className="truncate">{title}</span></button> : <strong className="min-w-0 break-words">{title}</strong>}
      {records && <button type="button" className="btn" disabled={busy} onClick={() => void place(null)}><Undo2/>{t('Undo')}</button>}
    </> : <span role="status" className="muted">{removed ? t('The project “{title}” was moved to the trash.', { title })
      : now.same ? t('There is a project “{title}” already, so no other one was made.', { title }) : t('This message is in no project.')}</span>}
    {!!others.length && <select className="field !w-auto max-w-full" aria-label={label} disabled={busy} value="" onChange={event => { if (event.target.value) void place(event.target.value) }}>
      <option value="">{label}</option>{others.map(({ id, title }) => <option key={id} value={id}>{title}</option>)}</select>}
    {failure && <p role="alert">{failure}</p>}
  </div>
}

export const ProjectReceipts = ({ steps, records, visible = true, onOpenRecord }: { steps?: readonly ToolStep[]; records?: Bootstrap['records']; visible?: boolean; onOpenRecord?: (id: string) => Promise<unknown> | void }) =>
  <>{steps?.flatMap(({ project }) => project ? [<ProjectReceipt key={project.receiptId} kept={project} records={records} visible={visible} onOpenRecord={onOpenRecord}/>] : [])}</>
