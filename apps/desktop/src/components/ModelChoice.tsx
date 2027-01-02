import { useRef, useState, type ReactNode } from 'react'
import { ArrowDown, ArrowUp, X } from 'lucide-react'
import type { Bootstrap, Effort, SettingsPatch, SolumSettings, Tier } from '../api'
import { programIn } from '../../../../packages/core/src/models/accountIds'
import { needsNoAccount } from '../../../../packages/core/src/models/modelsHere'
import { connectedPrograms, programOrder } from '../../../../packages/core/src/models/programOrder'
import { PROGRAMS } from '../../../../packages/core/src/models/programNames'
import { DEFAULT_RESERVE, KNOWN_TIERS, SETTING_RANGES, TIERS } from '../../../../packages/core/src/settings/settings'
import { counted, countedName, EFFORT_NAMES, effortsToSet, isLanguageModel, modelName, orderedName, ROLES, TIER_NAMES } from '../modelChoice'
import { useI18n } from '../i18n'
import { roomText } from '../limits'
import { Disclosure } from './ui'
import { MarkOfModel } from './ProgramBrand'
import { useRowDrag } from './rowDrag'
import { Group, Row, useFocusOn, ValueInput } from './settingsParts'

type Models = SolumSettings['models']
interface Props {
  models: Bootstrap['models']
  settings: Models
  /** Whether it was saved. */
  save: (patch: SettingsPatch['models']) => Promise<boolean>
  busy: boolean
  /** When given, a change that picks a model whose terms say that what is sent to it may learn asks first. */
  pick?: (id: string, apply: () => void) => void
}

/** The list with one of its entries at the place that another one has now. */
function moved(list: readonly string[], id: string, to: string): string[] {
  const rest = list.filter(other => other !== id), at = rest.indexOf(to) + (list.indexOf(id) < list.indexOf(to) ? 1 : 0)
  return [...rest.slice(0, at), id, ...rest.slice(at)]
}

/** By buttons or by dragging. The same model is never in it twice. */
function OrderList({ label, order, models, move, isLast, end }: {
  label: string; order: readonly string[]; models: Bootstrap['models']
  /** By its name, because the order can change in another window meanwhile. */
  move: (id: string, to: string) => void
  /** Those stand after all others, wherever they are moved. */
  isLast?: (id: string) => boolean
  /** What stands after the two arrows. `gone` keeps the focus in the list when that takes its own row away. */
  end: (id: string, gone: () => void) => ReactNode
}) {
  const { t, locale } = useI18n(), list = useRef<HTMLOListElement>(null), focusOn = useFocusOn()
  const passes = (id: string, other?: string) => other !== undefined && order.includes(other) && isLast?.(other) === isLast?.(id)
  const { held, over, hold } = useRowDrag(list, label, (id, at) => { if (id !== at.id && passes(id, at.id)) move(id, at.id) })
  // A button that was pressed can be gone or have nothing left to do. The focus goes to the one next to it then.
  const pressed = (id: string, index: number, button: number) => focusOn(() => {
    const rows = [...list.current?.children ?? []] as HTMLElement[], row = rows.find(({ dataset }) => dataset.id === id) ?? rows[Math.min(index, rows.length - 1)]
    const buttons = [...row?.querySelectorAll('button') ?? []]
    return buttons[button]?.disabled === false ? buttons[button] : buttons.find(({ disabled }) => !disabled)
  })
  const notes = (id: string) => {
    const model = models.find(other => other.id === id), local = id === 'ollama' || model?.kind === 'local'
    const there = models.some(other => other.available && isLanguageModel(other) && (other.id === id || programIn(other.id) === id))
    return [model?.learns && t('May learn from what you send'), !there ? t('Unavailable') : local ? t('On this computer') : model?.room && roomText(locale, model.room)].filter(Boolean).join(' · ')
  }
  return <ol ref={list} className="provider-priority" aria-label={label}>
    {order.map((id, index) => <li key={id} data-id={id} className="touch-none select-none" data-dragged={held === id || undefined}
      data-dragging={over?.id === id && held !== id || undefined} onPointerDown={event => hold(event, id)}>
      <MarkOfModel id={id} name={modelName(models, id, t)}/><span>{id === 'solum-local' ? t('No model') : orderedName(models, id, t)}<small>{notes(id)}</small></span>
      {([-1, 1] as const).map(direction => <button key={direction} type="button" className="icon" disabled={!passes(id, order[index + direction])}
        aria-label={t(direction === -1 ? 'Move {item} up' : 'Move {item} down', { item: orderedName(models, id, t) })} onClick={() => { pressed(id, index, direction === -1 ? 0 : 1); move(id, order[index + direction]!) }}>{direction === -1 ? <ArrowUp/> : <ArrowDown/>}</button>)}
      {end(id, () => pressed(id, index, 2))}</li>)}
  </ol>
}

/** Adds a model to an order. One whose provider may learn from what is sent to it says so here. */
function AddModel({ label, order, models, add, pick }: { label: string; order: readonly string[]; models: Bootstrap['models']; add: (id: string) => void; pick?: Props['pick'] }) {
  const { t } = useI18n(), others = models.filter(model => model.available && isLanguageModel(model) && !order.includes(model.id))
  return others.length ? <select aria-label={t('Add a model to {label}', { label })} value="" onChange={event => { const id = event.target.value; if (pick) pick(id, () => add(id)); else add(id) }}>
    <option value="">{t('Add a model…')}</option>{others.map(({ id, learns }) => <option key={id} value={id}>{orderedName(models, id, t) + (learns ? ' · ' + t('May learn from what you send') : '')}</option>)}</select> : null
}

const isProgram = (id: string) => (PROGRAMS as readonly string[]).includes(id) || id === 'ollama'

/** Whom Solum may choose: every connected program with a switch, and what the user has put beside them, such as a second account. */
export function Programs({ models, settings, save, busy, pick }: Props) {
  const { t } = useI18n(), { providerPriority: saved, providersOff: off, reserves } = settings
  const connected = connectedPrograms(models), order = [...saved, ...connected.filter(program => !saved.some(id => programIn(id) === program))]
  // One that is not there now keeps its place, and is not shown.
  const shown = programOrder({ providerPriority: saved, providersOff: [] }, connected)
  // What is off is written down with every change, because a list without that is read as one of an earlier version, where it said both.
  const store = (providerPriority: string[], providersOff = off) => void save({ providerPriority, providersOff })
  const label = t('Programs that Solum may choose')
  const plans = [...new Set([...counted(models).filter(({ id, available, kind, room }) => available && kind === 'cli' && !id.includes('/') && room && room.state !== 'unknown').map(({ id }) => id), ...Object.keys(reserves)])]
  return <Group title={label} hint={t('Solum takes the one with the most left until its reset. The order counts between equals, and it is the order of the menu in the chat.')}>
    <div className="settings-list"><OrderList label={label} order={shown} models={models} isLast={needsNoAccount} move={(id, to) => store(moved(order, id, to))} end={(id, gone) => isProgram(id)
      ? <button type="button" role="switch" className="mac-switch" aria-label={t('Solum may choose {name}', { name: modelName(models, id, t) })} aria-checked={!off.includes(id)} onClick={() => store(order, off.includes(id) ? off.filter(other => other !== id) : [...off, id])}><span/></button>
      : <button type="button" className="icon" aria-label={t('Remove {item} from {label}', { item: orderedName(models, id, t), label })} onClick={() => { gone(); store(order.filter(other => other !== id)) }}><X/></button>}/></div>
    <Disclosure title={t('Details')}>
      <Row label={t('Take turns')} id="settings-models-quotaTurns" hint={t('Instead of the one with the most left.')}><button id="settings-models-quotaTurns" type="button" role="switch" className="mac-switch" aria-label={t('Take turns')} aria-checked={settings.quotaTurns} onClick={() => void save({ quotaTurns: !settings.quotaTurns })}><span/></button></Row>
      {plans.map(id => <Row key={id} id={`reserve-${id}`} label={t('Reserve of {model} (%)', { model: countedName(models, id, t) })}><ValueInput id={`reserve-${id}`} label={t('Reserve of {model} (%)', { model: countedName(models, id, t) })} value={reserves[id] ?? DEFAULT_RESERVE} disabled={busy}
        min={SETTING_RANGES['models.reserves'][0]} max={SETTING_RANGES['models.reserves'][1]} onChange={share => save({ reserves: { [id]: share as number } })}/></Row>)}
      {!!plans.length && <p className="settings-hint">{t('A reserve is used only when no other program is left, and never by work that runs by itself.')}</p>}
      <AddModel label={label} order={order} models={models} add={id => store([...order, id])} pick={pick}/>
    </Disclosure>
  </Group>
}

/** Workers and jobs go by the work and by what is left. Whoever wants something else for one kind of work says so here. */
export function Workers({ models, settings, save, options, pick, busy }: Props & { options: { value: string; label: string; disabled?: boolean }[] }) {
  const { t } = useI18n()
  const [open, setOpen] = useState<readonly string[]>([])
  const select = (id: string, label: string, value: string, choices: ReactNode, change: (value: string) => void) =>
    <Row id={id} label={label}><select id={id} value={value} onChange={event => change(event.target.value)}>{choices}</select></Row>
  const named = counted(models).filter(({ id, kind, available, takesModel, account }) => kind === 'cli' && available && !id.includes('/') && (takesModel && !account || settings.tierModels[id])).map(({ id }) => id)
  return <Group title={t('Workers and jobs')} hint={t('They choose for themselves, by the work and by what is left of each plan.')}>
    <Disclosure title={t('Details')}>
      <p className="settings-hint">{t('A model that you pick for one kind of work is asked first.')}</p>
      {ROLES.map(([role, name]) => {
        const { effort, min, max, order } = settings.roles[role], picked = settings.taskOverrides[role], label = t(name)
        const change = (values: Partial<Models['roles'][typeof role]>) => void save({ roles: { [role]: values } })
        const level = effort === 'auto' ? '' : effort
        const summary = [level && t(EFFORT_NAMES[level]), (min !== 'light' || max !== 'top') && (min === max ? t(TIER_NAMES[min]) : t('{from} to {to}', { from: t(TIER_NAMES[min]), to: t(TIER_NAMES[max]) })), order.length > 0 && t('own order')].filter(Boolean).join(', ')
        return <div className="settings-role" key={role}>
          <Row id={`override-${role}`} label={label}><select id={`override-${role}`} value={picked} onChange={event => { const id = event.target.value, apply = () => void save({ taskOverrides: { [role]: id } }); if (pick) pick(id, apply); else apply() }}>
            <option value="">{t('Solum chooses')}</option>{options.map(option => <option key={option.value} value={option.value} disabled={option.disabled}>{option.label}</option>)}
            {picked && !options.some(option => option.value === picked) && <option value={picked} disabled>{picked === 'solum-local' ? t('No model') : modelName(models, picked, t) + ' · ' + t('Unavailable')}</option>}</select></Row>
          <Disclosure title={t('More for {role}', { role: label }) + (summary && `: ${summary}`)} onOpen={shown => setOpen(all => shown ? [...all, role] : all.filter(other => other !== role))}>{open.includes(role) && <>
            {/* Models in Ollama have neither levels nor strengths. */}
            {role !== 'local_private' && <>{select(`role-${role}-effort`, t('Thinking for {role}', { role: label }), level, <>
              <option value="">{t('Automatic')}</option>
              {effortsToSet(models, picked, level).map(one => <option key={one} value={one}>{t(EFFORT_NAMES[one])}</option>)}</>, value => change({ effort: value as Effort }))}
              {select(`role-${role}-min`, t('Weakest for {role}', { role: label }), min, TIERS.map(tier => <option key={tier} value={tier} disabled={TIERS.indexOf(tier) > TIERS.indexOf(max)}>{t(TIER_NAMES[tier])}</option>), value => change({ min: value as Tier }))}
              {select(`role-${role}-max`, t('Strongest for {role}', { role: label }), max, TIERS.map(tier => <option key={tier} value={tier} disabled={TIERS.indexOf(tier) < TIERS.indexOf(min)}>{t(TIER_NAMES[tier])}</option>), value => change({ max: value as Tier }))}
            </>}
            <div className="settings-list"><h4>{t('Order for {role}', { role: label })}</h4>
              {order.length ? <><OrderList label={t('Order for {role}', { role: label })} order={order} models={models} move={(id, to) => { if (order.includes(id)) change({ order: moved(order, id, to) }) }}
                  end={(id, gone) => <button type="button" className="icon" aria-label={t('Remove {item} from {label}', { item: orderedName(models, id, t), label: t('Order for {role}', { role: label }) })} onClick={() => { gone(); change({ order: order.filter(other => other !== id) }) }}><X/></button>}/>
                <AddModel label={t('Order for {role}', { role: label })} order={order} models={models} add={id => change({ order: [...order, id] })} pick={pick}/>
                <button type="button" className="btn" onClick={() => change({ order: [] })}>{t('Follow the general order')}</button></>
                : <><p className="muted">{t('It follows the general order.')}</p>{!!settings.providerPriority.length && <button type="button" className="btn" onClick={() => change({ order: settings.providerPriority })}>{t('Use an order of its own')}</button>}</>}
            </div></>}
          </Disclosure>
        </div>
      })}
      {named.map(id => <div className="settings-list" key={id}><h4>{modelName(models, id, t)}</h4>{TIERS.map(tier => {
        const label = t('{tier} of {model}', { tier: t(TIER_NAMES[tier]), model: modelName(models, id, t) }), key = `tier-${id}-${tier}`
        return <Row key={tier} id={key} label={t(TIER_NAMES[tier])}><ValueInput id={key} label={label} value={settings.tierModels[id]?.[tier] ?? ''} placeholder={KNOWN_TIERS[id]?.[tier] ?? t('Its own choice')} disabled={busy} onChange={name => save({ tierModels: { [id]: { [tier]: name as string } } })}/></Row>
      })}</div>)}
      {!!named.length && <p className="settings-hint">{t('The names are those that the program itself takes. The standard model also answers when you pick the program yourself. Solum cannot check a name before a message uses it.')}</p>}
    </Disclosure>
  </Group>
}
