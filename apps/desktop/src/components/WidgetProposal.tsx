import { useEffect, useState } from 'react'
import { Pencil, Undo2 } from 'lucide-react'
import type { Api, Bootstrap, ToolStep, WidgetAddition } from '../api'
import { sameWidget } from '../../../../packages/core/src/widgets/description'
import { sameWidgetContents } from '../../../../packages/core/src/widgets/match'
import { useI18n, type MessageKey } from '../i18n'
import { toChat, useWidgetRevision, widgetsForChat } from '../widgets'
import { useApi } from '../workspace'
import { errorMessage, useAction } from './ui'
import { WidgetView } from './WidgetView'

const ADDITIONS = {
  usage: 'Usage', records: 'other records', lines: 'more lines', part: 'another part', check: 'boxes to check off tasks', note: 'a button for a new note', ask: 'a question to the chat',
} as const satisfies Record<WidgetAddition, MessageKey>
/** In what a changed widget goes beyond the one before. It is on the screen before the yes. */
export function WhatIsMore({ adds }: { adds?: readonly WidgetAddition[] }) {
  const { t } = useI18n()
  return adds?.length ? <p role="status">{t('This shows or does more than before: {what}.', { what: adds.map(add => t(ADDITIONS[add])).join(', ') })}</p> : null
}

type Proposal = NonNullable<ToolStep['widgetProposal']>
/** A widget that a message has asked for, with what is in Solum now. It is saved by the yes here, and only as it stands here. */
function WidgetProposal({ proposal: { id, widget, wish, of }, models, visible, onOpenRecord }: { proposal: Proposal; models: Bootstrap['models']; visible: boolean; onOpenRecord?: (id: string) => void | Promise<unknown> }) {
  const api = useApi(), { t } = useI18n(), { run, busy, error } = useAction()
  const [look, setLook] = useState<Awaited<ReturnType<Api['lookAtWidget']>>>(), [failure, setFailure] = useState(''), [later, setLater] = useState(false)
  const about = of?.id ?? id, revision = useWidgetRevision()
  useEffect(() => {
    if (!visible || later) return
    let current = true
    void api.lookAtWidget(widget, undefined, about).then(result => {
      if (current) { setLook(result); setFailure('') }
    }, problem => { if (current) { setLook(undefined); setFailure(errorMessage(problem)) } })
    return () => { current = false }
  }, [api, about, widget, visible, later, revision])
  const act = async (key: string, what: () => Promise<unknown>) => {
    const done = await run(key, what)
    if (done && key === 'show') widgetsForChat.restored(api)
    widgetsForChat.changed()
  }
  const { saved, card } = look?.match ?? {}, own = saved?.id === about
  const exact = own && sameWidget(saved.widget, widget)
  const changes = !!of && own && !exact, other = !of && own && !sameWidgetContents(saved.widget, widget)
  const there = !changes && !other && !!(saved || card), hidden = there && card?.hidden
  const name = there ? card?.label ?? saved?.widget.title ?? widget.title : widget.title
  const add = () => act('save', () => changes ? api.changeWidget(saved.id, { widget, wish, seen: saved.updatedAt, agreed: true, chat: true }) : api.addWidget({ id, widget, wish, chat: true }))
  const undo = () => act('undo', () => of ? api.changeWidget(saved!.id, { widget: of.before, ...(of.wish && { wish: of.wish }), seen: saved!.updatedAt, agreed: true }) : api.removeWidget(saved!.id, saved!.updatedAt))
  const change = () => { widgetsForChat.set({ of: api, change: { id: there && saved ? saved.id : id, title: name } }); toChat() }
  const said = failure ? '' : later ? t('Not added') : !look ? t('Loading…') : hidden ? t('Hidden') : there ? t('On the first screen') : other ? t('On the first screen, and changed there since') : t('Waiting for your approval')
  return <section className="task-receipt space-y-3" aria-label={t('Proposed widget')}>
    <header className="flex gap-2 items-center justify-between"><strong className="break-words" dir="auto">{name}</strong><span role="status" className="muted text-xs">{said}</span></header>
    {later ? <div className="actions"><button type="button" className="btn" onClick={() => setLater(false)}>{t('Show')}</button></div> : <>
      {look && <WidgetView values={look.values} models={models} acts={{ open: onOpenRecord }}/>}
      {changes && <WhatIsMore adds={look?.adds}/>}
      {(error || failure) && <p role="alert">{error || failure}</p>}
      <div className="actions">
        {hidden && <button type="button" className="btn primary" disabled={!!busy} onClick={() => void act('show', () => api.showWidgetCard(card.id, widget, saved))}>{t('Show {item} on the first screen', { item: name })}</button>}
        {exact && !hidden ? <button type="button" className="btn" disabled={!!busy} onClick={() => void undo()}><Undo2/>{t('Undo')}</button> : !there && !other && <button type="button" className="btn" disabled={!!busy} onClick={() => setLater(true)}>{t('Not now')}</button>}
        <button type="button" className="btn" disabled={!!busy || !look} onClick={change}><Pencil/>{t('Change')}</button>
        {!there && !other && <button type="button" className="btn primary" disabled={!!busy || !look} onClick={() => void add()}>{t(changes ? 'Change it on the first screen' : 'Add to the first screen')}</button>}
      </div>
    </>}
  </section>
}

export const WidgetProposals = ({ steps, models, visible = true, onReviewHome, onOpenRecord }: { steps?: readonly ToolStep[]; models: Bootstrap['models']; visible?: boolean; onReviewHome?: () => void | Promise<void>; onOpenRecord?: (id: string) => void | Promise<unknown> }) => {
  const { t } = useI18n()
  return <>{steps?.flatMap(({ widgetProposal: proposal }) => !proposal ? [] : onReviewHome
    ? [<section key={proposal.id} className="task-receipt" aria-label={t('Proposed widget')}><strong dir="auto">{proposal.widget.title}</strong><div className="actions"><button type="button" className="btn" onClick={() => void onReviewHome()}>{t('Look at it in Home')}</button></div></section>]
    : [<WidgetProposal key={proposal.id} proposal={proposal} models={models} visible={visible} onOpenRecord={onOpenRecord}/>])}</>
}
