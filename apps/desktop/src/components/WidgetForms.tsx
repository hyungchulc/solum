import { useEffect, useId, useState } from 'react'
import type { Bootstrap, SavedWidget, WidgetAddition, WidgetSpec, WidgetValues } from '../api'
import { changedByHand, linesOf, sameWidget, WIDGET_LIMITS, WIDGET_SIZES } from '../../../../packages/core/src/widgets/description'
import { READY_WIDGETS, readyWidget, type ReadyWidget } from '../../../../packages/core/src/widgets/ready'
import { useI18n, type MessageKey } from '../i18n'
import { useApi } from '../workspace'
import { errorMessage, SegmentedControl } from './ui'
import { WhatIsMore } from './WidgetProposal'
import { UsageOptions } from './WidgetUsage'
import { WidgetView } from './WidgetView'

const SIZES = { small: 'Small', medium: 'Medium', large: 'Large' } as const satisfies Record<WidgetSpec['size'], MessageKey>
const READY = { due_this_week: 'Due this week', done_lately: 'Done in the last seven days', countdown: 'Countdown to a date', tagged_notes: 'Latest notes with a tag' } as const satisfies Record<ReadyWidget, MessageKey>
/** Undefined while something is missing that it needs. */
const tried = (make: () => WidgetSpec) => { try { return make() } catch { return undefined } }

/** What the widget would show, before it is saved. */
function useLook(widget: WidgetSpec | undefined, before?: WidgetSpec) {
  const api = useApi(), [look, setLook] = useState<{ of: string; values: WidgetValues; adds?: WidgetAddition[] }>(), [error, setError] = useState('')
  const now = widget && JSON.stringify(widget), was = before && JSON.stringify(before)
  useEffect(() => {
    if (!now) return
    let here = true
    // Not with every letter.
    const timer = setTimeout(() => api.lookAtWidget(JSON.parse(now) as WidgetSpec, was ? JSON.parse(was) as WidgetSpec : undefined).then(found => { if (here) { setLook({ of: now, ...found }); setError('') } }, problem => { if (here) setError(errorMessage(problem)) }), 200)
    return () => { here = false; clearTimeout(timer) }
  }, [api, now, was])
  return { look, error, /** What is on the screen is what would be saved. */ shown: !!now && look?.of === now }
}

/** The name, size, list length and usage settings can be edited here. */
export function WidgetForm({ made, models, busy, save, ask, close }: { made: SavedWidget; models: Bootstrap['models']; busy: boolean; save: (widget: WidgetSpec) => unknown; /** Missing while there is no chat for it. */ ask?: () => void; close: () => void }) {
  const { t } = useI18n(), id = useId(), lines = linesOf(made.widget)
  const [title, setTitle] = useState(made.widget.title), [size, setSize] = useState(made.widget.size), [count, setCount] = useState(String(lines ?? ''))
  const [parts, setParts] = useState(made.widget.parts)
  const widget = tried(() => changedByHand({ ...made.widget, parts }, { title, size, ...(lines !== undefined && { lines: Number(count) }) })), { look, error, shown } = useLook(widget, made.widget)
  return <form className="card space-y-3" aria-label={t('Change “{name}”', { name: made.widget.title })} onSubmit={event => { event.preventDefault(); if (widget && shown) void save(widget) }}
    onKeyDown={event => { if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); close() } }}>
    <label>{t('Name')}<input className="field" autoFocus required maxLength={WIDGET_LIMITS.title} value={title} onChange={event => setTitle(event.target.value)}/></label>
    <SegmentedControl label={t('Size')} value={size} options={WIDGET_SIZES.map(value => ({ value, label: t(SIZES[value]) }))} onChange={setSize}/>
    {parts.map((part, index) => part.kind === 'usage' && <UsageOptions key={index} period={part.period!} groupBy={part.groupBy!}
      change={options => setParts(current => current.map((one, i) => i === index ? { ...one, ...options } : one))}/>)}
    {lines !== undefined && <label htmlFor={id}>{t('Lines at most')}<input id={id} className="field" type="number" required min={1} max={WIDGET_LIMITS.listed} value={count} onChange={event => setCount(event.target.value)}/></label>}
    {look && <div role="group" aria-label={t('Preview')} className="task-receipt"><WidgetView values={look.values} models={models}/></div>}
    {shown && <WhatIsMore adds={look?.adds}/>}
    {error && <p role="alert">{error}</p>}
    <div className="actions">{ask && <button type="button" className="btn me-auto" onClick={ask}>{t('Change it in the chat')}</button>}<button type="button" className="btn" onClick={close}>{t('Cancel')}</button>
      <button className="btn primary" disabled={busy || !shown || sameWidget(made.widget, widget!)}>{t('Save')}</button></div>
  </form>
}

/** A few to start from, and the way to ask for any other one. */
export function AddWidget({ models, busy, add, ask }: { models: Bootstrap['models']; busy: boolean; add: (widget: WidgetSpec) => Promise<boolean>; ask?: (question?: string) => void }) {
  const { t } = useI18n(), [which, setWhich] = useState<ReadyWidget>(), [title, setTitle] = useState(''), [to, setTo] = useState(''), [tag, setTag] = useState('')
  const widget = which && tried(() => readyWidget(which, { title: title || (which === 'tagged_notes' && tag ? '#' + tag.trim().replace(/^#/, '') : t(READY[which])), to, tag })), { look, error, shown } = useLook(widget)
  const close = () => { setWhich(undefined); setTitle(''); setTo(''); setTag('') }
  return <section className="space-y-2" aria-label={t('Add a widget')}>
    <h4 className="font-medium">{t('Add a widget')}</h4>
    <div className="flex flex-wrap gap-2">{READY_WIDGETS.map(one => <button key={one} type="button" className="btn" aria-pressed={which === one} disabled={busy} onClick={() => { close(); setWhich(one) }}>{t(READY[one])}</button>)}</div>
    {ask && <div className="space-y-2">
      <p className="muted">{t('Or say in the chat what you want to see.')}</p>
      <div className="flex flex-wrap gap-2">
        <button type="button" className="btn" onClick={() => ask()}>{t('Ask in the chat')}</button>
        <button type="button" className="btn !whitespace-normal text-start" onClick={() => ask(t('Show this week’s usage by model on my dashboard'))}>{t('Show this week’s usage by model on my dashboard')}</button>
      </div>
    </div>}
    {which && <form className="card space-y-3" aria-label={t(READY[which])} onSubmit={event => { event.preventDefault(); if (widget && shown) void add(widget).then(added => { if (added) close() }) }}
      onKeyDown={event => { if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); close() } }}>
      {which === 'countdown' && <label>{t('Date')}<input className="field" type="date" autoFocus required value={to} onChange={event => setTo(event.target.value)}/></label>}
      {which === 'tagged_notes' && <label>{t('Tag')}<input className="field" autoFocus required maxLength={WIDGET_LIMITS.tag} value={tag} onChange={event => setTag(event.target.value)}/></label>}
      <label>{t('Name')}<input className="field" maxLength={WIDGET_LIMITS.title} placeholder={t(READY[which])} value={title} onChange={event => setTitle(event.target.value)}/></label>
      {widget && look && <div role="group" aria-label={t('Preview')} className="task-receipt"><WidgetView values={look.values} models={models}/></div>}
      {error && <p role="alert">{error}</p>}
      <div className="actions"><button type="button" className="btn" onClick={close}>{t('Cancel')}</button><button className="btn primary" disabled={busy || !shown}>{t('Add to the first screen')}</button></div>
    </form>}
  </section>
}
