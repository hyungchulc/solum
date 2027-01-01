import { useId, useRef, useState, type ReactNode } from 'react'
import { ArrowDown, ArrowUp, X } from 'lucide-react'
import type { Bootstrap, Effort, SettingsPatch, SolumSettings, Tier } from '../api'
import { DEFAULT_RESERVE, SETTING_RANGES, TIERS } from '../../../../packages/core/src/settings/settings'
import { PRESETS, presetChanges, presetOf, startAuto, type Preset } from '../../../../packages/core/src/settings/presets'
import { changeText, counted, countedName, EFFORT_NAMES, effortsToSet, isLanguageModel, MODE_NAMES, modelName, orderedName, PRESET_HINTS, PRESET_NAMES, ROLES, TIER_NAMES } from '../modelChoice'
import { useI18n } from '../i18n'
import { Disclosure, SegmentedControl } from './ui'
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

/** A preset only fills in the settings below it. What it would change is shown first, and exactly that is saved. */
export function Presets({ models, settings, save, busy }: Props) {
  const { t } = useI18n()
  const [looked, setLooked] = useState<Preset>()
  const current = presetOf(settings), id = useId(), choice = useRef<HTMLSelectElement>(null), focusOn = useFocusOn()
  // The button that was pressed goes away with the preview, and the focus must not go with it.
  const close = () => { setLooked(undefined); focusOn(() => choice.current) }
  const shown = looked === current ? undefined : looked, changes = shown && presetChanges(shown, settings)
  return <Group title={t('Presets')} hint={t('A preset fills in the settings below, and nothing else. It keeps the models that you picked for a role, your reserves and your limits, except that “Only on this computer” takes out what is elsewhere. When you change one of them later, this says “Custom”.')}>
    <Row label={t('Preset')} id={id} hint={current && t(PRESET_HINTS[current])}><select ref={choice} id={id} disabled={busy} value={shown ?? current ?? ''} onChange={event => setLooked(event.target.value as Preset || undefined)}>
      {!current && <option value="">{t('Custom')}</option>}
      {PRESETS.map(preset => <option key={preset} value={preset}>{t(PRESET_NAMES[preset])}</option>)}
    </select></Row>
    {shown && changes && <div role="group" aria-label={t('What “{preset}” changes', { preset: t(PRESET_NAMES[shown]) })} className="settings-list" aria-live="polite">
      <h4>{t('What “{preset}” changes', { preset: t(PRESET_NAMES[shown]) })}</h4><p className="muted">{t(PRESET_HINTS[shown])}</p>
      <ul className="preset-changes">{(Object.keys(changes) as (keyof Models)[]).map(key => {
        const after = changeText(t, models, key, changes[key])
        return <li key={key}><strong>{after.name}</strong><span><span className="muted">{t('Now:')}</span> {changeText(t, models, key, settings[key]).value}</span><span><span className="muted">{t('Then:')}</span> {after.value}</span></li>
      })}</ul>
      <div className="actions"><button type="button" className="btn" disabled={busy} onClick={close}>{t('Cancel')}</button>
        <button type="button" className="btn primary" disabled={busy} onClick={() => void save(changes).then(saved => { if (saved) close() })}>{t('Use this preset')}</button></div>
    </div>}
  </Group>
}

export function RoutingMode({ settings, save }: Pick<Props, 'settings' | 'save'>) {
  const { t } = useI18n(), { routingMode } = settings
  return <Row label={t('Routing mode')}><SegmentedControl confirm label={t('Routing mode')} value={routingMode} options={(['auto', 'quota', 'auto_quota', 'manual'] as const).map(value => ({ value, label: t(MODE_NAMES[value]) }))}
    // Who switches Auto on here gets it as it is described here. It stays as it was for whoever has it.
    onChange={next => void save({ routingMode: next, ...(next.startsWith('auto') && !routingMode.startsWith('auto') && startAuto(settings)) })}/></Row>
}

function Toggle({ id, label, hint, on, change }: { id: string; label: string; hint?: string; on: boolean; change: (on: boolean) => void }) {
  return <Row label={label} id={id} hint={hint}><button id={id} type="button" role="switch" className="mac-switch" aria-label={label} aria-checked={on} onClick={() => change(!on)}><span/></button></Row>
}

/** By buttons or by dragging. The same model is never in it twice. */
export function OrderList({ label, order, models, save, pick }: { label: string; order: string[]; models: Bootstrap['models']; save: (order: string[]) => void; pick?: Props['pick'] }) {
  const { t } = useI18n()
  // By its name, because the order can change in another window meanwhile.
  const move = (id: string, to: number) => { const next = order.filter(other => other !== id); if (order.includes(id)) save([...next.slice(0, to), id, ...next.slice(to)]) }
  const others = models.filter(model => model.available && isLanguageModel(model) && !order.includes(model.id))
  // A model whose provider may learn from what is sent to it says so wherever Auto can be set to ask it.
  const shown = (id: string) => { const model = models.find(other => other.id === id); return (id==="solum-local"?t("No model"):orderedName(models, id, t)) + (model?.learns ? ' · ' + t('May learn from what you send') : '') + (!models.some(model=>model.available&&(model.id===id||model.kind==='local'&&model.command===id&&isLanguageModel(model))) ? ' · '+t('Unavailable') : '') }
  const list = useRef<HTMLOListElement>(null), focusOn = useFocusOn()
  const { held, over, hold } = useRowDrag(list, label, (id, at) => { if (id !== at.id && order.includes(at.id)) move(id, order.indexOf(at.id)) })
  // A button that was pressed can be gone or have nothing left to do. The focus goes to the one next to it then.
  const pressed = (id: string, index: number, button: number) => focusOn(() => {
    const rows = [...list.current?.children ?? []] as HTMLElement[], row = rows.find(({ dataset }) => dataset.id === id) ?? rows[Math.min(index, rows.length - 1)]
    const buttons = [...row?.querySelectorAll('button') ?? []]
    return buttons[button]?.disabled === false ? buttons[button] : buttons.find(({ disabled }) => !disabled)
  })
  return <><ol ref={list} className="provider-priority" aria-label={label}>
    {order.map((id, index) => <li key={id} data-id={id} className="touch-none select-none" data-dragged={held === id || undefined}
      data-dragging={over?.id === id && held !== id || undefined} onPointerDown={event => hold(event, id)}>
      <span>{index + 1}. {shown(id)}</span>{([-1, 1] as const).map(direction => <button key={direction} type="button" className="icon" disabled={index + direction < 0 || index + direction >= order.length}
        aria-label={t(direction === -1 ? 'Move {item} up' : 'Move {item} down', { item: orderedName(models, id, t) })} onClick={() => { pressed(id, index, direction === -1 ? 0 : 1); move(id, index + direction) }}>{direction === -1 ? <ArrowUp/> : <ArrowDown/>}</button>)}
      <button type="button" className="icon" aria-label={t('Remove {item} from {label}', { item: orderedName(models, id, t), label })} onClick={() => { pressed(id, index, 2); save(order.filter(other => other !== id)) }}><X/></button></li>)}
  </ol>
  {!!others.length && <select aria-label={t('Add a model to {label}', { label })} value="" onChange={event => { const id = event.target.value, apply = () => save([...order, id]); if (pick) pick(id, apply); else apply() }}>
    <option value="">{t('Add a model…')}</option>{others.map(({ id }) => <option key={id} value={id}>{shown(id)}</option>)}</select>}
  </>
}

/** The main model and the others: who answers, how strong and how long it thinks, each by itself. */
export function Roles({ models, settings, save, options, pick }: Props & { options: { value: string; label: string; disabled?: boolean }[] }) {
  const { t } = useI18n()
  const [open, setOpen] = useState<readonly string[]>([])
  const select = (id: string, label: string, value: string, choices: ReactNode, change: (value: string) => void) =>
    <Row id={id} label={label}><select id={id} value={value} onChange={event => change(event.target.value)}>{choices}</select></Row>
  return <Group title={t('Roles')} hint={t('For Auto and Quota: your main model for the chat, and others for single kinds of work. A model that you pick here is asked first and comes before both. Manual asks the default provider for everything, but the level of thinking holds there, too.')}>
    {ROLES.map(([role, name]) => {
      const { effort, min, max, order } = settings.roles[role], picked = settings.taskOverrides[role]
      const change = (values: Partial<Models['roles'][typeof role]>) => void save({ roles: { [role]: values } })
      const label = role === 'chat' ? t('Main model') : t(name)
      const summary = [effort && (effort === 'auto' ? t('Automatic') : t(EFFORT_NAMES[effort])), (min !== 'light' || max !== 'top') && (min === max ? t(TIER_NAMES[min]) : t('{from} to {to}', { from: t(TIER_NAMES[min]), to: t(TIER_NAMES[max]) })), order.length > 0 && t('own order')].filter(Boolean).join(', ')
      return <div className="settings-role" key={role}>
        <Row id={`override-${role}`} label={label} hint={role === 'chat' ? t('The main model, for conversation.') : undefined}><select id={`override-${role}`} value={picked} onChange={event => { const id = event.target.value, apply = () => void save({ taskOverrides: { [role]: id } }); if (pick) pick(id, apply); else apply() }}>
          <option value="">{t('Use default')}</option>{options.map(option => <option key={option.value} value={option.value} disabled={option.disabled}>{option.label}</option>)}
          {picked&&!options.some(option=>option.value===picked)&&<option value={picked} disabled>{picked==='solum-local'?t('No model'):modelName(models,picked,t)+' · '+t('Unavailable')}</option>}</select></Row>
        <Disclosure title={t('More for {role}', { role: label }) + (summary && `: ${summary}`)} onOpen={shown => setOpen(all => shown ? [...all, role] : all.filter(other => other !== role))}>{open.includes(role) && <>
          {/* Models in Ollama have neither levels nor strengths. */}
          {role !== 'local_private' && <>{select(`role-${role}-effort`, t('Thinking for {role}', { role: label }), effort, <>
            <option value="">{t('Same as in general')}</option><option value="auto">{t('Automatic')}</option>
            {effortsToSet(models, picked, effort).map(level => <option key={level} value={level}>{t(EFFORT_NAMES[level])}</option>)}</>, value => change({ effort: value as Effort }))}
            {select(`role-${role}-min`, t('Weakest for {role}', { role: label }), min, TIERS.map(tier => <option key={tier} value={tier} disabled={TIERS.indexOf(tier) > TIERS.indexOf(max)}>{t(TIER_NAMES[tier])}</option>), value => change({ min: value as Tier }))}
            {select(`role-${role}-max`, t('Strongest for {role}', { role: label }), max, TIERS.map(tier => <option key={tier} value={tier} disabled={TIERS.indexOf(tier) < TIERS.indexOf(min)}>{t(TIER_NAMES[tier])}</option>), value => change({ max: value as Tier }))}
          </>}
          <div className="settings-list"><h4>{t('Order for {role}', { role: label })}</h4>
            {order.length ? <><OrderList label={t('Order for {role}', { role: label })} order={order} models={models} save={order => change({ order })} pick={pick}/><button type="button" className="btn" onClick={() => change({ order: [] })}>{t('Follow the general order')}</button></>
              : <><p className="muted">{t('It follows the general order.')}</p>{!!settings.providerPriority.length && <button type="button" className="btn" onClick={() => change({ order: settings.providerPriority })}>{t('Use an order of its own')}</button>}</>}
          </div></>}
        </Disclosure>
      </div>
    })}
  </Group>
}

export function AutoAndQuota({ models, settings, save, busy }: Props) {
  const { t } = useI18n()
  const programs = counted(models).filter(model => model.kind === 'cli' && model.available && isLanguageModel(model)).map(({ id }) => id)
  const savedReserves = Object.keys(settings.reserves).filter(id => !programs.includes(id))
  const named = programs.filter(id => settings.tierModels[id] || models.find(model => model.id === id && !model.account)?.takesModel)
  return <>
    <Group title={t('Auto')} hint={t('Auto guesses from the kind, the length and the words of a message, such as “quickly” or “carefully”. When it is off, Auto goes by your order alone.')}>
      <Toggle id="settings-models-autoDifficulty" label={t('Go by how hard a message is')} on={settings.autoDifficulty} change={autoDifficulty => void save(autoDifficulty ? startAuto(settings) : { autoDifficulty })}/>
      {named.map(id => <div className="settings-list" key={id}><h4>{modelName(models, id, t)}</h4>{TIERS.map(tier => {
        const label = t('{tier} of {model}', { tier: t(TIER_NAMES[tier]), model: modelName(models, id, t) }), key = `tier-${id}-${tier}`
        return <Row key={tier} id={key} label={t(TIER_NAMES[tier])}><ValueInput id={key} label={label} value={settings.tierModels[id]?.[tier] ?? ''} placeholder={t('Its own choice')} disabled={busy} onChange={name => save({ tierModels: { [id]: { [tier]: name as string } } })}/></Row>
      })}</div>)}
      {!!named.length && <p className="settings-hint px-4 pb-3">{t('The names are those that the program itself takes. The standard model also answers when you pick the program yourself. Solum cannot check a name before a message uses it.')}</p>}
    </Group>
    <Group title={t('Quota')} hint={t('Quota asks the subscription whose room would expire first: what is left of it, without the reserve, by the time until it resets. It never takes a weaker model because a message looks easy. One that does not report how much is left, such as Codex, gets the place of a week that is used evenly, and equals take turns. The reserve is free on the last day before a reset. Before that, it is used only for you, and only when nothing else is left.')}>
      <Toggle id="settings-models-quotaTurns" label={t('Take turns')} hint={t('Instead of what expires first.')} on={settings.quotaTurns} change={quotaTurns => void save({ quotaTurns })}/>
      {[...programs, ...savedReserves].map(id => <Row key={id} id={`reserve-${id}`} label={t('Reserve of {model} (%)', { model: countedName(models, id, t) })} hint={programs.includes(id)?undefined:t('Unavailable')}><ValueInput id={`reserve-${id}`} label={t('Reserve of {model} (%)', { model: countedName(models, id, t) })} value={settings.reserves[id] ?? DEFAULT_RESERVE}
        min={SETTING_RANGES['models.reserves'][0]} max={SETTING_RANGES['models.reserves'][1]} onChange={share => save({ reserves: { [id]: share as number } })}/></Row>)}
    </Group>
  </>
}
