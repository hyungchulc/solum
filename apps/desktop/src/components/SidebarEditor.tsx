import { useEffect, useRef, useState } from 'react'
import { ArrowDown, ArrowUp, Eye, EyeOff, X } from 'lucide-react'
import {
  addSidebarItem, addSidebarSection, isBuiltinSidebarSection, moveSidebarItem, moveSidebarSection, readSidebarTarget, removeSidebarItem, removeSidebarSection, renameSidebarSection,
  setSidebarItemHidden, SIDEBAR_LIMITS, SIDEBAR_SETTINGS_TABS, sidebarTargetKey, type SidebarItem, type SidebarLayout, type SidebarPage, type SidebarTarget, type SidebarTargetKind,
} from '../../../../packages/core/src/settings/sidebarLayout'
import type { Bootstrap, MemoryPageList } from '../api'
import { isImeEvent } from '../commandPalette'
import { useI18n, type MessageKey } from '../i18n'
import { memoryAtHand, sidebarCommands, sidebarPages, sidebarTabs, sidebarTarget } from '../sidebarItems'
import type { SidebarPresetsState } from '../sidebarPresets'
import { useApi } from '../workspace'
import { useRowDrag } from './rowDrag'
import { useFocusOn, ValueInput } from './settingsParts'
import { errorMessage } from './ui'

const kinds = { page: 'Page', view: 'Saved view', record: 'Record', memory: 'Memory page', job: 'Scheduled job', settings: 'Settings tab', command: 'Command', link: 'Web link' } as const satisfies Record<SidebarTargetKind, MessageKey>
const kindOrder = Object.keys(kinds) as SidebarTargetKind[]
/** More than these are found by typing. */
const MOST = 50
/** A row that is the heading of a section. No item can have this id, because ids are trimmed. */
const head = (section: string) => ' ' + section

/** Beside another item. The place is counted without the one that moves. */
function beside(layout: SidebarLayout, id: string, other: string, after: boolean): SidebarLayout {
  const section = layout.sections.find(({ items }) => items.some(item => item.id === other))
  if (!section || id === other) return layout
  return moveSidebarItem(layout, id, { sectionId: section.id, index: section.items.filter(item => item.id !== id).findIndex(item => item.id === other) + Number(after) })
}

/** The items of the sidebar one by one: their order, their sections, what is hidden, and items of the user's own. Each change is saved at once. */
export function SidebarEditor({ sidebar, data }: { sidebar: SidebarPresetsState; data: Bootstrap }) {
  const { t } = useI18n(), { layout } = sidebar
  const list = useRef<HTMLOListElement>(null), focusOn = useFocusOn()
  const [section, setSection] = useState('')
  /** A section keeps its name when nothing is written there. The field starts again with it then. */
  const [unnamed, setUnnamed] = useState(0)
  const save = (next: SidebarLayout) => next === layout ? Promise.resolve(true) : sidebar.save(next)
  const shows = ({ target }: SidebarItem) => target.kind !== 'page' || !!sidebarPages[target.page]
  const sectionName = ({ id, name }: SidebarLayout['sections'][number]) => name ?? t(id === 'workspace' ? 'Workspace' : id === 'automation' ? 'Automation' : 'Sidebar')
  const rows = layout.sections.flatMap(section => [{ id: head(section.id), section, item: undefined }, ...section.items.filter(shows).map(item => ({ id: item.id, section, item }))])
  const nameOf = (item: SidebarItem) => item.label ?? sidebarTarget(item.target, data, t).name ?? t('Unavailable sidebar item')

  /** Before or after a row. A heading stands for the beginning of its own section and the end of the one before it. */
  function put(id: string, at: { id: string; after: boolean }) {
    const row = rows.find(row => row.id === at.id)
    if (!row) return
    if (row.item) { void save(beside(layout, id, at.id, at.after)); return }
    const before = layout.sections[layout.sections.indexOf(row.section) - 1]
    void save(at.after || !before ? moveSidebarItem(layout, id, { sectionId: row.section.id, index: 0 }) : moveSidebarItem(layout, id, { sectionId: before.id }))
  }
  const { held, over, hold } = useRowDrag(list, 'sidebar', put)
  /** The list is switched off while it is saved, so the focus comes back to the button, or to the one next to it. */
  const pressed = (id: string, button: number) => focusOn(() => {
    const row = ([...list.current?.children ?? []] as HTMLElement[]).find(({ dataset }) => dataset.id === id), buttons = [...row?.querySelectorAll('button') ?? []]
    return row && (buttons[button]?.disabled === false ? buttons[button] : buttons.find(({ disabled }) => !disabled))
  })
  const arrows = (name: string, first: boolean, last: boolean, move: (direction: -1 | 1) => void, id: string) => ([-1, 1] as const).map(direction =>
    <button key={direction} type="button" className="icon" disabled={direction === -1 ? first : last} aria-label={t(direction === -1 ? 'Move {item} up' : 'Move {item} down', { item: name })}
      onClick={() => { pressed(id, direction === -1 ? 0 : 1); move(direction) }}>{direction === -1 ? <ArrowUp/> : <ArrowDown/>}</button>)
  function addSection() {
    const name = section.trim()
    if (!name || layout.sections.length >= SIDEBAR_LIMITS.sections) return
    let number = 1
    while (layout.sections.some(({ id }) => id === 'own-' + number)) number++
    void save(addSidebarSection(layout, { id: 'own-' + number, name })).then(saved => { if (saved) setSection('') })
  }
  /** What is in it goes to the section above or below, so that a page is not lost with it. */
  function removeSection(id: string) {
    const at = layout.sections.findIndex(section => section.id === id), next = layout.sections[at - 1] ?? layout.sections[at + 1]
    if (next && next.items.length + layout.sections[at]!.items.length <= SIDEBAR_LIMITS.itemsPerSection) void save(removeSidebarSection(layout.sections[at]!.items.reduce((now, item) => moveSidebarItem(now, item.id, { sectionId: next.id }), layout), id))
  }
  if (sidebar.status === 'unverified') return null
  return <fieldset className="space-y-2" disabled={sidebar.status !== 'ready'}>
    <legend className="font-medium">{t('Arrange the sidebar')}</legend>
    <p className="muted">{t('Drag an item or use its arrows, also into another section. The pages of Solum can be hidden and shown again here. What you add yourself can be removed.')}</p>
    <ol ref={list} className="provider-priority" aria-label={t('Arrange the sidebar')}>{rows.map(({ id, section, item }, index) => {
      if (!item) {
        const at = layout.sections.indexOf(section), name = sectionName(section), own = !isBuiltinSidebarSection(section.id)
        return <li key={id} data-id={id} data-dragging={over?.id === id || undefined}>
          {own ? <div className="flex-1"><ValueInput key={section.id + unnamed} id={'sidebar-section-' + section.id} label={t('Name of the section {name}', { name })} value={name} onChange={async text => {
            const next = [...String(text).trim()].slice(0, SIDEBAR_LIMITS.label).join('').trim()
            if (!next) { setUnnamed(unnamed + 1); return true }
            return save(renameSidebarSection(layout, section.id, next))
          }}/></div> : <span className="font-medium">{name}</span>}
          {arrows(name, at === 0, at === layout.sections.length - 1, direction => void save(moveSidebarSection(layout, section.id, at + direction)), id)}
          {own && <button type="button" className="icon" aria-label={t('Remove {item} from {label}', { item: name, label: t('Sidebar') })} onClick={() => removeSection(section.id)}><X/></button>}
        </li>
      }
      const { icon: Icon } = sidebarTarget(item.target, data, t), name = nameOf(item), page = item.target.kind === 'page'
      return <li key={id} data-id={id} className="touch-none select-none ps-3" data-dragged={held === id || undefined} data-dragging={over?.id === id && held !== id || undefined} onPointerDown={event => hold(event, id)}>
        <Icon size={15} aria-hidden="true" className="text-tertiary"/><span className={'break-words min-w-0' + (item.hidden ? ' text-tertiary' : '')} dir="auto">{name}{item.hidden && ' · ' + t('Hidden')}</span>
        {arrows(name, index === 1, index === rows.length - 1, direction => {
          const next = rows[index + direction]!
          // Up over its own heading is the end of the section before, and down over the next one its beginning.
          put(id, { id: next.id, after: direction === 1 })
        }, id)}
        {(page || item.hidden) && <button type="button" className="icon" aria-label={t(item.hidden ? 'Show {item} in the sidebar' : 'Hide {item} in the sidebar', { item: name })}
          onClick={() => { pressed(id, 2); void save(setSidebarItemHidden(layout, id, !item.hidden)) }}>{item.hidden ? <EyeOff/> : <Eye/>}</button>}
        {!page && <button type="button" className="icon" aria-label={t('Remove {item} from {label}', { item: name, label: t('Sidebar') })} onClick={() => { pressed(rows[index - 1]!.id, 0); void save(removeSidebarItem(layout, id)) }}><X/></button>}
      </li>
    })}</ol>
    <AddItem layout={layout} data={data} save={save}/>
    <div className="settings-list-add"><input aria-label={t('Name of a new section')} placeholder={t('Name of a new section')} maxLength={SIDEBAR_LIMITS.label} value={section} onChange={event => setSection(event.target.value)}
      onKeyDown={event => { if (event.key === 'Enter' && !isImeEvent(event)) { event.preventDefault(); addSection() } }}/><button type="button" className="btn" disabled={!section.trim() || layout.sections.length >= SIDEBAR_LIMITS.sections} onClick={addSection}>{t('Add a section')}</button></div>
  </fieldset>
}

type Choice = { target: SidebarTarget; name: string; label?: string }

function AddItem({ layout, data, save }: { layout: SidebarLayout; data: Bootstrap; save: (next: SidebarLayout) => Promise<boolean> }) {
  const api = useApi(), { t } = useI18n()
  const [kind, setKind] = useState<SidebarTargetKind | ''>(''), [picked, setPicked] = useState(''), [filter, setFilter] = useState('')
  const [url, setUrl] = useState(''), [name, setName] = useState('')
  const [pages, setPages] = useState<{ instance: string; list?: MemoryPageList; error?: string }>()
  const instance = memoryAtHand(data)?.instance
  useEffect(() => {
    if (kind !== 'memory' || !instance) return
    let live = true
    api.memoryPages(instance).then(list => { if (live) setPages({ instance, list }) }, failure => { if (live) setPages({ instance, error: errorMessage(failure) }) })
    return () => { live = false }
  }, [api, kind, instance])
  const choose = (next: SidebarTargetKind | '') => { setKind(next); setPicked(''); setFilter(''); setUrl(''); setName('') }

  const there = new Set(layout.sections.flatMap(({ items }) => items.map(({ target }) => sidebarTargetKey(target))))
  const own = (target: SidebarTarget): Choice => ({ target, name: sidebarTarget(target, data, t).name ?? '' })
  const found = pages?.instance === instance ? pages : undefined
  const all: Record<Exclude<SidebarTargetKind, 'link'>, () => Choice[]> = {
    page: () => (Object.keys(sidebarPages) as SidebarPage[]).map(page => own({ kind: 'page', page })),
    settings: () => SIDEBAR_SETTINGS_TABS.map(tab => ({ target: { kind: 'settings', tab }, name: t(sidebarTabs[tab]) })),
    view: () => data.savedViews.map(({ id, name }) => ({ target: { kind: 'view', viewId: id }, name })),
    // There are too many captures, and the app holds only the newest ones.
    record: () => data.records.filter(({ type }) => type !== 'capture').map(({ id, title }) => ({ target: { kind: 'record', recordId: id }, name: title })),
    memory: () => (found?.list?.pages ?? []).filter(({ path }) => [...path].length <= SIDEBAR_LIMITS.path).map(({ path, title }) => ({ target: { kind: 'memory', path }, name: title, label: [...title.trim()].slice(0, SIDEBAR_LIMITS.label).join('') })),
    job: () => data.jobs.map(({ id }) => own({ kind: 'job', jobId: id })),
    command: () => Object.keys(sidebarCommands).map(commandId => own({ kind: 'command', commandId })),
  }
  const term = filter.trim().normalize('NFC').toLowerCase()
  const left = kind && kind !== 'link' ? all[kind]().filter(({ target }) => !there.has(sidebarTargetKey(target))) : []
  const matching = left.filter(({ name }) => !term || name.normalize('NFC').toLowerCase().includes(term))
  const choice = matching.slice(0, MOST).find(({ target }) => sidebarTargetKey(target) === picked)
  let link: SidebarTarget | undefined
  if (kind === 'link') try { link = readSidebarTarget({ kind, url }) } catch { /* It is not an address yet. */ }
  const target = link ?? choice?.target, full = layout.sections.reduce((sum, { items }) => sum + items.length, 0) >= SIDEBAR_LIMITS.items
  const already = !!link && there.has(sidebarTargetKey(link))
  const place = layout.sections.find(({ id, items }) => id === 'workspace' && items.length < SIDEBAR_LIMITS.itemsPerSection) ?? layout.sections.find(({ items }) => items.length < SIDEBAR_LIMITS.itemsPerSection)
  function add() {
    if (!target || !place || full || already) return
    const label = kind === 'link' ? name.trim() : choice?.label
    void save(addSidebarItem(layout, { target, sectionId: place.id, ...(label && { label }) })).then(saved => { if (saved) choose('') })
  }
  const enter = (event: React.KeyboardEvent) => { if (event.key === 'Enter' && !isImeEvent(event)) { event.preventDefault(); add() } }
  return <div className="space-y-2">
    <div className="flex flex-wrap gap-2 items-center">
      <select className="field !w-auto" aria-label={t('Add to the sidebar')} value={kind} onChange={event => choose(event.target.value as SidebarTargetKind | '')}>
        <option value="">{t('Add to the sidebar')}</option>{kindOrder.map(kind => <option key={kind} value={kind}>{t(kinds[kind])}</option>)}</select>
      {(kind === 'record' || kind === 'memory') && <input className="field !w-auto" type="search" aria-label={t(kind === 'record' ? 'Search records' : 'Filter pages')} placeholder={t(kind === 'record' ? 'Search records' : 'Filter pages')} value={filter} onChange={event => setFilter(event.target.value)}/>}
      {kind === 'link' ? <><input className="field !w-auto flex-1" type="url" aria-label={t('Address')} placeholder={t('Address')} spellCheck={false} value={url} onChange={event => setUrl(event.target.value)} onKeyDown={enter}/>
        <input className="field !w-auto" aria-label={t('Name')} placeholder={t('Name')} maxLength={SIDEBAR_LIMITS.label} value={name} onChange={event => setName(event.target.value)} onKeyDown={enter}/></>
        : kind && !!matching.length && <select className="field !w-auto min-w-0 max-w-full" aria-label={t(kinds[kind])} value={choice ? picked : ''} onChange={event => setPicked(event.target.value)}>
          <option value="">{t('Choose…')}</option>{matching.slice(0, MOST).map(({ target, name }) => <option key={sidebarTargetKey(target)} value={sidebarTargetKey(target)}>{name}</option>)}</select>}
      {kind && <button type="button" className="btn" disabled={!target || !place || full || already} onClick={add}>{t('Add')}</button>}
    </div>
    {kind === 'link' ? url.trim() && !link ? <p role="status" className="muted">{t('An address begins with http:// or https://, and has no password in it.')}</p> : already && <p role="status" className="muted">{t('This is in the sidebar already.')}</p>
      : kind === 'memory' && instance && !found ? <p role="status" className="muted">{t('Loading…')}</p>
      : kind === 'memory' && found?.error ? <p role="alert">{found.error}</p>
      : kind && !matching.length ? <p role="status" className="muted">{t('There is nothing here to add.')}</p>
      : matching.length > MOST && <p className="muted">{t('{count} more. Type to narrow it down.', { count: matching.length - MOST })}</p>}
  </div>
}
