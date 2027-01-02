import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Gauge, Plus, Zap } from 'lucide-react'
import type { Bootstrap, Effort } from '../api'
import { menuHost } from '../contextMenu'
import { useI18n } from '../i18n'
import { roomText } from '../limits'
import { EFFORT_NAMES, effortsFor, hasModelSelection, isLanguageModel, modelName } from '../modelChoice'
import { keepPick, modelIn, pickFor, providerIn, providersOf, type Level, type Picked, type ProviderPick } from '../modelPicks'
import { chatModel, isChoosing } from '../../../../packages/core/src/settings/settings'
import { nearestEffort } from '../../../../packages/core/src/models/choice'
import { OPENCODE_TERMS_VERSION } from '../../../../packages/core/src/models/openCodeTerms'
import { LearnConsentDialog, needsLearnConsent, type LearnAnswer, type LearnChoice } from './LearnConsent'
import { MenuButton, type MenuEntry } from './MenuButton'
import { MarkOfModel } from './ProgramBrand'
import { errorMessage } from './ui'
import './homeModelControls.css'

type Models = Bootstrap['models']
export const providerOfChoice = (models: Models, id: string): string => models.find(item => item.id === id)?.provider ?? id
export const availabilityOfChoice = (models: Models, id: string): boolean => models.some(item => item.id === id && item.available && (isChoosing(id) || isLanguageModel(item)))

const levelName = (level: Level) => level === 'none' ? 'None' as const : EFFORT_NAMES[level]

/** Names differ in length with each model and language, so it is measured how much of the programs fits: the logo and the name, one of the two, or the mark alone. */
function useRoomFor(names: string) {
  const row = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const node = row.current
    if (!node) return
    const fit = () => {
      for (const compact of ['no', 'one', 'mark']) {
        node.dataset.compact = compact
        node.setAttribute('data-measure', '')
        const end = node.lastElementChild?.getBoundingClientRect().right ?? 0, fits = end <= node.getBoundingClientRect().right
        node.removeAttribute('data-measure')
        if (fits) return
      }
    }
    fit()
    // Until the fonts have come, another one is measured.
    document.fonts?.addEventListener('loadingdone', fit)
    const observer = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(fit)
    observer?.observe(node)
    return () => { document.fonts?.removeEventListener('loadingdone', fit); observer?.disconnect() }
  }, [names])
  return row
}

/**
 * Who answers, in three menus beside each other: the provider, one of its models, and how long that one thinks. What cannot be
 * chosen has no menu. The ids are those that solumd reports, and the one that is chosen is sent unchanged.
 */
export function HomeModelControls({ id: place, models, picked, defaultModel, effort, defaultEffort, disabled, change, learn, label, onDevice = false, needsConsentInHome, connect, forgets = false }: {
  /** Of the first menu, for what leads here. */
  id?: string
  models: Models; picked: string; defaultModel: string; effort?: Effort; disabled: boolean
  /** What "Default" stands for, when that is a level. */
  defaultEffort?: Effort | 'auto'
  /** Without a model, the default is followed. */
  change: (selection: { modelId?: string; effort?: Effort }) => void
  /** When given, picking a model whose terms say that what is sent to it may learn asks first, unless a yes to the current terms is on record. */
  learn?: LearnChoice
  /** What the three are for, when that is not the message below. */
  label?: string
  /** Only models on this computer may answer, so there is nothing to compare. */
  onDevice?: boolean
  /** A window that cannot ask for that yes shows such a model, and leaves the choice to Home. */
  needsConsentInHome?: (id: string) => boolean
  /** Leads to where another program is connected. */
  connect?: () => void
  /** Nothing of what is chosen here is remembered for the next time. */
  forgets?: boolean
}) {
  const { t, locale } = useI18n()
  const [asking, setAsking] = useState<{ model: Models[number]; next: Picked }>(), [problem, setProblem] = useState('')
  // A yes that was just kept here, so this picker asks nothing more before the workspace is read again.
  const [kept, setKept] = useState<readonly string[]>([])
  const providers = useMemo(() => providersOf(models.map(item => needsConsentInHome?.(item.id) ? { ...item, available: false } : item)), [models, needsConsentInHome])

  const standard = chatModel(defaultModel), id = chatModel(picked || standard), byQuota = isChoosing(id), chosen = hasModelSelection(id)
  const provider = chosen && !byQuota ? providers.find(item => item.id === providerIn(id)) : undefined, model = modelIn(provider, id)
  const quota = models.find(item => item.id === 'quota'), takes = onDevice ? undefined : quota?.takes
  const nameOf = (program: string) => providers.find(item => item.id === program)?.name ?? modelName(models, program, t)

  const apply = (next: Picked) => change({ modelId: next.modelId === standard ? undefined : next.modelId, effort: next.effort })
  const choose = (next: Picked) => {
    const consent = { ...learn?.consent, ...Object.fromEntries(kept.map(one => [one, OPENCODE_TERMS_VERSION])) }
    if (!learn || !needsLearnConsent(models, consent, next.modelId)) return apply(next)
    setProblem(''); setAsking({ model: models.find(item => item.id === next.modelId)!, next })
  }
  const answer = async (how: LearnAnswer) => {
    const { model: { id: asked }, next } = asking!
    if (how === 'cancel') return setAsking(undefined)
    try {
      if (how === 'once') await learn!.allowOnce(asked)
      else { await learn!.remember(asked); setKept(list => [...list, asked]) }
      setAsking(undefined); apply(next)
    } catch (failure) { setProblem(errorMessage(failure)) }
  }

  const hintOf = ({ available, signedOut, without, room }: ProviderPick) => !available ? t(signedOut ? 'Not signed in' : 'Unavailable')
    : without ? t(without === 'here' ? 'On this computer' : 'Billed by use') : room && roomText(locale, room)
  const programs: MenuEntry[] = [
    ...(quota?.available || byQuota ? [{ id: 'quota', label: t(onDevice ? 'Only on this computer' : 'Quota'), line: onDevice ? undefined : t('Uses the program with the most left until its reset.'), icon: <Gauge className="provider-sign" aria-hidden="true"/>, checked: byQuota }] : []),
    ...providers.filter(item => item.available || item === provider).map(item => ({ id: item.id, label: item.name, hint: hintOf(item), icon: <MarkOfModel id={item.id} name={item.name}/>, checked: item === provider, disabled: !item.available })),
    ...(connect ? [{ id: 'connect', label: t(providers.some(({ available }) => available) ? 'Connect another…' : 'Connect an AI'), icon: <Plus className="provider-sign" aria-hidden="true"/>, apart: true }] : []),
  ]
  const chooseProvider = (next: string) => {
    if (next === 'connect') return connect?.()
    if (next === (byQuota ? 'quota' : provider?.id)) return
    // So that the model and the level are there again when somebody comes back to this one.
    if (chosen && !forgets) keepPick({ modelId: id, effort })
    choose(pickFor(providers.find(item => item.id === next)))
  }

  const level = model?.peers?.find(peer => peer.id === id)?.level, fast = !!model?.fast && model.fast === id
  const versions: MenuEntry[] = [
    ...(provider?.models ?? []).map(item => ({ id: item.id, label: item.byProgram ? t('Default model') : item.name, line: item.learns ? t('May learn from what you send') : undefined, hint: item.available ? undefined : t('Unavailable'), checked: item === model, disabled: !item.available })),
    ...(model?.fast ? [{ id: 'fast', label: t('Fast mode'), line: t('May use up your plan faster.'), icon: <Zap aria-hidden="true"/>, checked: fast, isSwitch: true, apart: true }] : []),
  ]
  const chooseModel = (next: string) => {
    if (next === 'fast') return choose({ modelId: fast ? model!.id : model!.fast!, effort })
    const other = provider?.models.find(item => item.id === next)
    if (other && other !== model) choose({ modelId: other.peers?.find(peer => peer.level === level && peer.available)?.id ?? next, effort: effort && other.efforts.includes(effort) ? effort : undefined })
  }

  const efforts = byQuota ? effortsFor(models, id) : model?.efforts ?? [], set = effort && efforts.includes(effort) ? effort : undefined
  const usual = defaultEffort && defaultEffort !== 'auto' ? nearestEffort(defaultEffort, efforts) : undefined
  const levels: MenuEntry[] = model?.peers ? model.peers.map(peer => ({ id: peer.id, label: t(levelName(peer.level)), checked: peer.id === id, disabled: !peer.available }))
    : efforts.length ? [{ id: '', label: t('Default'), hint: usual && t(levelName(usual)), checked: !set }, ...efforts.map(item => ({ id: item, label: t(levelName(item)), checked: item === set }))] : []
  const chooseLevel = (next: string) => choose(model?.peers ? { modelId: next } : { modelId: id, effort: next as Effort || undefined })

  const modelText = model?.byProgram ? t('Default model') : model?.name ?? models.find(item => item.id === id)?.name ?? id.slice(id.indexOf('/') + 1)
  const answers = byQuota ? takes : providerIn(id), shown = level ?? set ?? usual, levelText = shown && t(levelName(shown))
  const programText = !chosen ? t('Choose an AI') : byQuota ? t(onDevice ? 'Only on this computer' : 'Quota') : nameOf(providerIn(id))
  const row = useRoomFor([programText, takes, modelText, levelText, fast, locale].join())
  return <>
    <div ref={row} className="home-model-controls" role="group" aria-label={label ?? t('Answer model')}>
      <MenuButton id={place} label={t('Provider')} value={byQuota && takes ? `${programText} · ${nameOf(takes)}` : programText} entries={programs} onChoose={chooseProvider} disabled={disabled || !programs.length}
        icon={chosen && (answers ? <MarkOfModel id={answers} name={nameOf(answers)}/> : <Gauge className="provider-sign" aria-hidden="true"/>)}>
        {chosen && !byQuota ? <span className="provider-name">{programText}</span> : <span>{programText}</span>}{byQuota && takes && <span className="provider-name"> · {nameOf(takes)}</span>}
      </MenuButton>
      {chosen && !byQuota && (versions.length > 1 || !model) && <MenuButton label={t('Model')} value={fast ? `${modelText}, ${t('Fast mode')}` : modelText} entries={versions} onChoose={chooseModel} disabled={disabled || !versions.length} mark={fast && <Zap className="fast-sign" aria-hidden="true"/>}>{model?.byProgram ? t('Default') : modelText}</MenuButton>}
      {levels.length > 1 && <MenuButton label={t('Thinking')} value={levelText ?? t('Default')} entries={levels} onChoose={chooseLevel} disabled={disabled}>{levelText ?? t('Thinking')}</MenuButton>}
    </div>
    {asking && createPortal(<LearnConsentDialog model={asking.model} error={problem || undefined} onChoose={how => void answer(how)}/>, menuHost())}
  </>
}
