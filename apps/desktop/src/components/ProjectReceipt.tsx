import { useEffect, useRef, useState } from 'react'
import type { Bootstrap, ToolStep } from '../api'
import { useI18n } from '../i18n'
import { useApi } from '../workspace'
import { DoneCard } from './DoneCard'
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
  const lost = unknown && gone === now.id, here = !!now.id && !lost
  return <DoneCard label={t('Project')} title={title} over={!here} open={onOpenRecord && record ? () => void onOpenRecord(record.id) : undefined} undo={records && here ? { busy, run: () => void place(null) } : undefined} failure={failure}
    line={here ? t(now.made ? 'New project' : 'Project') : lost ? t('It is not in Solum any more.') : removed ? t('It is in the trash.') : now.same ? t('There is a project “{title}” already, so no other one was made.', { title }) : t('This message is in no project.')}>
    {!!others.length && <select className="field !w-auto max-w-full" aria-label={label} disabled={busy} value="" onChange={event => { if (event.target.value) void place(event.target.value) }}>
      <option value="">{label}</option>{others.map(({ id, title }) => <option key={id} value={id}>{title}</option>)}</select>}
  </DoneCard>
}

export const ProjectReceipts = ({ steps, records, visible = true, onOpenRecord }: { steps?: readonly ToolStep[]; records?: Bootstrap['records']; visible?: boolean; onOpenRecord?: (id: string) => Promise<unknown> | void }) =>
  <>{steps?.flatMap(({ project }) => project ? [<ProjectReceipt key={project.receiptId} kept={project} records={records} visible={visible} onOpenRecord={onOpenRecord}/>] : [])}</>
