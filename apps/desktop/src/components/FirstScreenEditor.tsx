import { useEffect, useRef, useState } from 'react'
import { ArrowDown, ArrowUp, Eye, EyeOff } from 'lucide-react'
import { moveDashboardCard, setDashboardCardHidden, type DashboardCard, type DashboardLayout } from '../../../../packages/core/src/settings/dashboardLayout'
import { isFirstArrangement, type FirstScreenArrangement } from '../firstScreenLayout'
import { useI18n } from '../i18n'
import { useRowDrag } from './rowDrag'
import { useFocusOn } from './settingsParts'

/** The parts of the first screen one by one, as the sidebar has its items: their order, and what is hidden. Each change is saved at once and shows below. */
export function FirstScreenEditor({ arrangement, nameOf, done }: { arrangement: FirstScreenArrangement; nameOf: (card: DashboardCard) => string; done: () => void }) {
  const { t } = useI18n(), { layout, status, save } = arrangement, cards = layout?.cards ?? []
  const list = useRef<HTMLOListElement>(null), close = useRef<HTMLButtonElement>(null), again = useRef<HTMLButtonElement>(null), confirmation = useRef<HTMLButtonElement>(null), refresh = useRef<HTMLButtonElement>(null)
  const focusOn = useFocusOn()
  const [confirm, setConfirm] = useState(false), [said, setSaid] = useState('')
  // From the button at the end of the screen to the first thing here.
  useEffect(() => { (list.current?.querySelector<HTMLButtonElement>('button:enabled') ?? close.current)?.focus() }, [])
  useEffect(() => { if (confirm) confirmation.current?.focus() }, [confirm])

  /** To a place that is counted without the part that moves. */
  function put(id: string, to: number) {
    const from = cards.findIndex(card => card.id === id)
    if (!layout || from < 0 || to < 0 || to >= cards.length || from === to) return
    setSaid('')
    void save(moveDashboardCard(layout, id, to)).then(saved => { if (saved) setSaid(t('{item} is now at place {place} of {count}.', { item: nameOf(cards[from]!), place: to + 1, count: cards.length })) })
  }
  const { held, over, hold } = useRowDrag(list, 'first-screen', (id, at) => {
    if (id !== at.id) put(id, cards.filter(card => card.id !== id).findIndex(card => card.id === at.id) + Number(at.after))
  })
  /** The list is switched off while it is saved, so the focus comes back to the button, or to the one next to it. When it was not saved, to what helps. */
  const pressed = (id: string, button: number) => focusOn(() => {
    if (refresh.current) return refresh.current
    const row = ([...list.current?.children ?? []] as HTMLElement[]).find(({ dataset }) => dataset.id === id), buttons = [...row?.querySelectorAll('button') ?? []]
    return buttons[button]?.disabled === false ? buttons[button] : buttons.find(({ disabled }) => !disabled)
  })
  const cancel = () => { setConfirm(false); focusOn(() => again.current) }
  const reset = () => {
    setConfirm(false); setSaid(''); focusOn(() => close.current)
    void arrangement.reset().then(saved => { if (saved) setSaid(t('The first screen is as it was at first.')) })
  }
  const busy = status === 'loading' || status === 'saving'
  return <section className="card mb-4 space-y-2" aria-label={t('Arrange the first screen')} aria-busy={busy}>
    <fieldset className="space-y-2" disabled={status !== 'ready'}>
      <legend className="font-medium">{t('Arrange the first screen')}</legend>
      <p className="muted">{t('Drag a part or use its arrows. The eye hides it or shows it again. A hidden part loads nothing.')}</p>
      <ol ref={list} className="provider-priority" aria-label={t('Arrange the first screen')}>{cards.map((card, index) => {
        const { id, hidden } = card, name = nameOf(card)
        return <li key={id} data-id={id} className="touch-none select-none" data-dragged={held === id || undefined} data-dragging={over?.id === id && held !== id || undefined} onPointerDown={event => hold(event, id)}>
          <span className={'break-words min-w-0' + (hidden ? ' text-tertiary' : '')} dir="auto">{name}{hidden && ' · ' + t('Hidden')}</span>
          {([-1, 1] as const).map(direction => <button key={direction} type="button" className="icon" disabled={index + direction < 0 || index + direction >= cards.length}
            aria-label={t(direction === -1 ? 'Move {item} up' : 'Move {item} down', { item: name })} onClick={() => { pressed(id, direction === -1 ? 0 : 1); put(id, index + direction) }}>{direction === -1 ? <ArrowUp/> : <ArrowDown/>}</button>)}
          <button type="button" className="icon" aria-label={t(hidden ? 'Show {item} on the first screen' : 'Hide {item} on the first screen', { item: name })}
            onClick={() => { pressed(id, 2); setSaid(''); void save(setDashboardCardHidden(layout!, id, !hidden)) }}>{hidden ? <EyeOff/> : <Eye/>}</button>
        </li>
      })}</ol>
    </fieldset>
    {status === 'unverified' && <div className="space-y-2"><p role="alert" className="muted">{t('The arrangement could not be read or saved. Refresh before changing it.')}</p>
      <button type="button" className="btn" ref={refresh} onClick={() => { focusOn(() => close.current); void arrangement.reload() }}>{t('Refresh')}</button></div>}
    {confirm && <div role="group" aria-label={t('Reset')} className="card space-y-2" onKeyDown={event => { if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); cancel() } }}>
      <p>{t('Show every part again, in the order that Solum came with?')}</p>
      <div className="flex flex-wrap gap-2"><button type="button" className="btn primary" ref={confirmation} disabled={status !== 'ready'} onClick={reset}>{t('Reset')}</button><button type="button" className="btn" onClick={cancel}>{t('Cancel')}</button></div>
    </div>}
    <div className="flex flex-wrap gap-2">
      <button type="button" className="btn" ref={again} disabled={status !== 'ready' || confirm || !layout || isFirstArrangement(layout)} onClick={() => setConfirm(true)}>{t('Reset')}</button>
      <button type="button" className="btn" ref={close} onClick={done}>{t('Done')}</button>
    </div>
    <p role="status" className="sr-only">{said}</p>
  </section>
}
