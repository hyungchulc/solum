import { useCallback, useEffect, useRef, useState } from 'react'
import { Pencil, Undo2 } from 'lucide-react'
import type { SavedWidget, ToolStep, WidgetAddition, WidgetValues } from '../api'
import { sameWidget } from '../../../../packages/core/src/widgets/description'
import { useI18n, type MessageKey } from '../i18n'
import { toChat, widgetsForChat } from '../widgets'
import { useApi } from '../workspace'
import { errorMessage, useAction } from './ui'
import { WidgetView } from './WidgetView'

const ADDITIONS = {
  records: 'other records', lines: 'more lines', part: 'another part', check: 'boxes to check off tasks', note: 'a button for a new note', ask: 'a question to the chat',
} as const satisfies Record<WidgetAddition, MessageKey>
/** In what a changed widget goes beyond the one before. It is on the screen before the yes. */
export function WhatIsMore({ adds }: { adds?: readonly WidgetAddition[] }) {
  const { t } = useI18n()
  return adds?.length ? <p role="status">{t('This shows or does more than before: {what}.', { what: adds.map(add => t(ADDITIONS[add])).join(', ') })}</p> : null
}

type Proposal = NonNullable<ToolStep['widgetProposal']>
/** A widget that a message has asked for, with what is in Solum now. It is saved by the yes here, and only as it stands here. */
function WidgetProposal({ proposal: { id, widget, wish, of }, visible, onOpenRecord }: { proposal: Proposal; visible: boolean; onOpenRecord?: (id: string) => void | Promise<unknown> }) {
  const api = useApi(), { t } = useI18n(), { run, busy, error } = useAction()
  // Undefined until solumd has said whether there is one of it already.
  const [saved, setSaved] = useState<SavedWidget | null>(), [look, setLook] = useState<{ values: WidgetValues; adds?: WidgetAddition[] }>(), [failure, setFailure] = useState(''), [later, setLater] = useState(false)
  const alive = useRef(true), about = of?.id ?? id
  const read = useCallback(async () => {
    try {
      const there = (await api.widgets()).find(one => one.id === about) ?? null, seen = await api.lookAtWidget(widget, there?.widget)
      if (alive.current) { setSaved(there); setLook(seen); setFailure('') }
    } catch (problem) { if (alive.current) setFailure(errorMessage(problem)) }
  }, [api, about, widget])
  useEffect(() => { alive.current = true; if (visible) void read(); return () => { alive.current = false } }, [read, visible])
  const act = async (key: string, what: () => Promise<unknown>) => { await run(key, what); widgetsForChat.changed(); await read() }
  // The one that it would change can be gone. Then it is a new one like any other.
  const there = saved && sameWidget(saved.widget, widget), changes = !!of && !!saved && !there, other = !of && !!saved && !there
  const add = () => act('save', () => changes ? api.changeWidget(saved!.id, { widget, wish, seen: saved!.updatedAt, agreed: true, chat: true }) : api.addWidget({ id, widget, wish, chat: true }))
  const undo = () => act('undo', () => of ? api.changeWidget(saved!.id, { widget: of.before, ...(of.wish && { wish: of.wish }), seen: saved!.updatedAt, agreed: true }) : api.removeWidget(saved!.id, saved!.updatedAt))
  const change = () => { widgetsForChat.set({ of: api, change: { id: there ? saved!.id : id, title: widget.title } }); toChat() }
  const said = failure ? '' : saved === undefined ? t('Loading…') : there ? t('On the first screen') : other ? t('On the first screen, and changed there since') : later ? t('Not added') : t('Waiting for your approval')
  return <section className="task-receipt space-y-3" aria-label={t('Proposed widget')}>
    <header className="flex gap-2 items-center justify-between"><strong className="break-words" dir="auto">{widget.title}</strong><span role="status" className="muted text-xs">{said}</span></header>
    {later ? <div className="actions"><button type="button" className="btn" onClick={() => setLater(false)}>{t('Show')}</button></div> : <>
      {look && <WidgetView values={look.values} acts={{ open: onOpenRecord }}/>}
      {changes && <WhatIsMore adds={look?.adds}/>}
      {(error || failure) && <p role="alert">{error || failure}</p>}
      <div className="actions">
        {there ? <button type="button" className="btn" disabled={!!busy} onClick={() => void undo()}><Undo2/>{t('Undo')}</button> : !other && <button type="button" className="btn" disabled={!!busy} onClick={() => setLater(true)}>{t('Not now')}</button>}
        <button type="button" className="btn" disabled={!!busy || saved === undefined} onClick={change}><Pencil/>{t('Change')}</button>
        {!there && !other && <button type="button" className="btn primary" disabled={!!busy || !look || saved === undefined} onClick={() => void add()}>{t(changes ? 'Change it on the first screen' : 'Add to the first screen')}</button>}
      </div>
    </>}
  </section>
}

export const WidgetProposals = ({ steps, visible = true, onReviewHome, onOpenRecord }: { steps?: readonly ToolStep[]; visible?: boolean; onReviewHome?: () => void | Promise<void>; onOpenRecord?: (id: string) => void | Promise<unknown> }) => {
  const { t } = useI18n()
  return <>{steps?.flatMap(({ widgetProposal: proposal }) => !proposal ? [] : onReviewHome
    ? [<section key={proposal.id} className="task-receipt" aria-label={t('Proposed widget')}><strong dir="auto">{proposal.widget.title}</strong><div className="actions"><button type="button" className="btn" onClick={() => void onReviewHome()}>{t('Look at it in Home')}</button></div></section>]
    : [<WidgetProposal key={proposal.id} proposal={proposal} visible={visible} onOpenRecord={onOpenRecord}/>])}</>
}
