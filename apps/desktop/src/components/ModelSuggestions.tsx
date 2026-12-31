import { useEffect, useId, useRef, useState } from 'react'
import type {
  ModelChangedField, ModelDefaultComparison, ModelFacts, ModelSuggestion, ModelSuggestionDecision,
  ModelSuggestionStateView, ModelSuggestionsAnswer, ModelSuggestionSummaryAnswer, ModelSwitch, SolumSettings,
} from '../api'
import { vendorOf } from '../../../../packages/core/src/models/apiVendors'
import { modelSwitches } from '../../../../packages/core/src/models/modelSwitch'
import { formatMoment, formatNumber, useI18n, type SupportedLocale } from '../i18n'
import { ROLES } from '../modelChoice'
import { openedModels } from '../openedModels'
import { useApi } from '../workspace'
import { errorMessage, StatusPill } from './ui'

/**
 * New model suggestions (issue 527, desktop side; daemon routes in `modelUpdateRoutes.ts`, slices 2–5).
 *
 * A standalone section for Settings → Models: the heading label carries the non-consuming count from
 * `GET /api/models/suggestions/summary`, so reading the badge never swallows a notice. Opening the list calls
 * `GET /api/models/suggestions`, which runs one check and records the snapshot of this workspace; each card shows
 * only the verified facts, what changed since the previously seen version (`changedFields`) and the comparison with
 * the current default model (`comparison`). Ignore, Snooze, Dismiss and Dismiss all store the user's decision
 * through the daemon; already-decided models can be shown again. No token or provider secret is shown. "Try in this
 * chat" picks the model for the shared Home draft, and nothing else changes. Only "Use it" changes which model is asked: exactly the places that stand beside it, and the daemon refuses when they have changed.
 *
 * The daemon keeps undecided suggestions durably and returns only candidates verified by its current eligible
 * catalog. Treat each list as authoritative: unavailable/policy-excluded models must not survive in the UI.
 * A change of the bound workspace api resets all reads and decisions for that workspace.
 *
 * The text lives here as English defaults and can be overridden through `labels`, so the locale catalogs can be
 * translated by their own owner without touching this component.
 */
export interface ModelSuggestionsText {
  title: string
  badge: string
  badgeLabel: string
  description: string
  review: string
  check: string
  checking: string
  close: string
  checkAgain: string
  loading: string
  retry: string
  empty: string
  baseline: string
  detectionOff: string
  muted: string
  muteProvider: string
  resumeProvider: string
  providerNoticeScope: string
  saidMuted: string
  saidResumed: string
  providerResponseInvalid: string
  summaryError: string
  listError: string
  actionError: string
  dismissAll: string
  use: string
  useLabel: string
  tryIt: string
  tryLabel: string
  ownKey: string
  unanswered: string
  useInstead: string
  useDefault: string
  useNowhere: string
  useAlready: string
  saidUse: string
  placeDefault: string
  ignore: string
  snooze: string
  dismiss: string
  ignoreLabel: string
  snoozeLabel: string
  dismissLabel: string
  saidIgnore: string
  saidSnooze: string
  saidDismiss: string
  saidDismissAll: string
  saidShowAgain: string
  context: string
  contextUnknown: string
  thinking: string
  thinkingNone: string
  fast: string
  version: string
  pricing: string
  released: string
  found: string
  trains: string
  noTrains: string
  consentBadge: string
  consentNote: string
  yes: string
  no: string
  unknown: string
  none: string
  changedTitle: string
  changedField: string
  fieldVersion: string
  fieldContext: string
  fieldEfforts: string
  fieldFast: string
  fieldLearns: string
  comparisonTitle: string
  comparisonContext: string
  comparisonEffortsAdded: string
  comparisonEffortsRemoved: string
  comparisonFast: string
  comparisonLearns: string
  comparisonVersion: string
  comparisonPricing: string
  comparisonSame: string
  comparisonNotManual: string
  comparisonSameAsDefault: string
  comparisonNotListed: string
  comparisonAmbiguous: string
  decidedTitle: string
  statusIgnored: string
  statusDismissed: string
  statusSnoozed: string
  statusSnoozeEnded: string
  showAgain: string
  showAgainLabel: string
}

export const MODEL_SUGGESTION_TEXT = {
  title: 'New models',
  badge: '{count} new',
  badgeLabel: 'New model suggestions: {count}',
  description: 'Solum reads only the model lists of the providers you configured. Nothing is switched until you choose.',
  review: 'Review new models ({count})',
  check: 'Check for new models',
  checking: 'Checking…',
  close: 'Close',
  checkAgain: 'Check again',
  loading: 'Checking your providers…',
  retry: 'Try again',
  empty: 'No new models right now.',
  baseline: 'Solum recorded the models that are here now. From now on it tells you when a new one appears.',
  detectionOff: 'Telling you about new models is switched off in Settings → Models.',
  muted: 'Asking about new models from these providers is muted: {providers}',
  muteProvider: 'Mute new-model notices for {provider}',
  resumeProvider: 'Resume new-model notices for {provider}',
  providerNoticeScope: 'This changes only notices, not the provider connection, model or routing.',
  saidMuted: 'New-model notices for {provider} are muted.',
  saidResumed: 'Future new-model notices for {provider} are enabled.',
  providerResponseInvalid: 'The provider notice change could not be verified. Check again.',
  summaryError: 'Could not check for new models.',
  listError: 'Could not read the new models.',
  actionError: 'That action did not finish.',
  dismissAll: 'Dismiss all',
  use: 'Use it',
  tryIt: 'Try in this chat',
  tryLabel: 'Try {model} in this chat',
  ownKey: 'Uses your own API key. The company bills you for each use, apart from any subscription. It receives your message and matching notes.',
  unanswered: 'Did not answer now: {providers}. What they listed last is shown.',
  useLabel: 'Use {model}: {change}',
  useInstead: 'Use instead of {model}',
  useDefault: 'Use as default model',
  useNowhere: 'Solum picks the model by itself now, and no role has one of this provider. You can choose this one under “Roles” or in the chat.',
  useAlready: 'You use this model already.',
  saidUse: '“{model}” is used now. {change}',
  placeDefault: 'Default model',
  ignore: 'Ignore',
  snooze: 'Snooze 7 days',
  dismiss: 'Dismiss',
  ignoreLabel: 'Ignore {model}',
  snoozeLabel: 'Snooze {model} for 7 days',
  dismissLabel: 'Dismiss {model}',
  saidIgnore: '“{model}” is ignored. Solum will not ask about this version again.',
  saidSnooze: '“{model}” is snoozed. Solum will ask again in 7 days.',
  saidDismiss: '“{model}” is dismissed. Solum will not ask about this version again.',
  saidDismissAll: 'Dismissed {count}.',
  saidShowAgain: '“{model}” will be shown again.',
  context: 'Context: {count} tokens',
  contextUnknown: 'Context length: not stated',
  thinking: 'Thinking: {levels}',
  thinkingNone: 'Thinking levels: not stated',
  fast: 'Fast mode: {value}',
  version: 'Version: {value}',
  pricing: 'Price: {value}',
  released: 'Released {date}',
  found: 'Found {time}',
  trains: 'Trains on what you send',
  noTrains: 'Does not train on what you send',
  consentBadge: 'Asks for consent',
  consentNote: 'This model trains on what you send it. Solum asks for your agreement before any chat uses it.',
  yes: 'Yes',
  no: 'No',
  unknown: 'not stated',
  none: 'none',
  changedTitle: 'What changed since Solum last saw this model',
  changedField: '{field}: {from} → {to}',
  fieldVersion: 'Version',
  fieldContext: 'Context length',
  fieldEfforts: 'Thinking levels',
  fieldFast: 'Fast mode',
  fieldLearns: 'Trains on what you send',
  comparisonTitle: 'Compared with your current default model ({model})',
  comparisonContext: 'Context: {from} → {to} tokens{delta}',
  comparisonEffortsAdded: 'Thinking levels added: {levels}',
  comparisonEffortsRemoved: 'Thinking levels removed: {levels}',
  comparisonFast: 'Fast mode: {from} → {to}',
  comparisonLearns: 'Trains on what you send: {from} → {to}',
  comparisonVersion: 'Version: {from} → {to}',
  comparisonPricing: 'Price: {from} → {to}',
  comparisonSame: 'The verified facts match your current default model.',
  comparisonNotManual: 'Your default is {model}, which picks a model for each request, so there is no single model to compare with.',
  comparisonSameAsDefault: 'This is your current default model, so there is no other model to compare with. What changed from the previous version is shown above.',
  comparisonNotListed: 'Solum cannot verify the facts of your current default model ({model}), so nothing is compared.',
  comparisonAmbiguous: 'Your current default model ({model}) is listed with different facts, so nothing is compared.',
  decidedTitle: 'Already decided',
  statusIgnored: 'Ignored',
  statusDismissed: 'Dismissed',
  statusSnoozed: 'Snoozed until {until}',
  statusSnoozeEnded: 'Snooze ended — asks again on the next check',
  showAgain: 'Show again',
  showAgainLabel: 'Show {model} again',
} as const satisfies ModelSuggestionsText

export interface ModelSuggestionsProps {
  /** How often the non-consuming summary is read for the badge. 0 reads it once. */
  pollMs?: number
  /** Open the suggestion list at once. */
  defaultOpen?: boolean
  /** Called after a decision was stored, so the caller can refresh anything that shows models. */
  onChanged?: () => void
  /** What "Use it" needs. Without it there is no such button. `pick` asks first when the terms of the model need a yes. */
  use?: { settings: SolumSettings['models']; nameOf: (id: string) => string; pick: (id: string, apply: () => void) => void; used: (settings: SolumSettings) => void; /** Leads to Home with this model picked for what is written there next. */ tryIt?: (id: string) => void }
  /** Text overrides, so each locale catalog can translate the section without editing this file. */
  labels?: Partial<ModelSuggestionsText>
}

const fill = (template: string, params: Record<string, string | number>) =>
  template.replace(/\{(\w+)\}/g, (token, name: string) => Object.hasOwn(params, name) ? String(params[name]) : token)

function summaryFor(list: ModelSuggestionsAnswer): ModelSuggestionSummaryAnswer {
  const byProvider: Record<string, number> = Object.create(null)
  for (const item of list.suggestions) byProvider[item.provider] = (byProvider[item.provider] ?? 0) + 1
  return { count: list.suggestions.length, byProvider, requiresConsent: list.suggestions.filter(item => item.requiresConsent).length,
    checkedAt: list.checkedAt, enabled: list.enabled, baseline: list.baseline, mutedProviders: list.mutedProviders }
}

const providerId = (value: unknown): value is string => typeof value === 'string' && value.length > 0 && value.length <= 200 && value === value.trim() && !/[\u0000-\u001f\u007f]/u.test(value)
function verifiedMuted(value: unknown): string[] | undefined {
  if (!Array.isArray(value) || !value.every(providerId) || new Set(value).size !== value.length) return undefined
  return value
}
const decisionOf = ({ provider, modelId, fingerprint }: ModelSuggestion): ModelSuggestionDecision => ({ provider, modelId, fingerprint })
const nameOf = (suggestion: ModelSuggestion) => suggestion.facts.name ?? suggestion.modelId

type Level = readonly string[]

function levelsOf(levels: Level, text: ModelSuggestionsText): string {
  return levels.length ? levels.join(', ') : text.none
}

function yesNo(value: boolean | null, text: ModelSuggestionsText): string {
  return value === null ? text.unknown : value ? text.yes : text.no
}

function changedLines(fields: readonly ModelChangedField[], text: ModelSuggestionsText, locale: SupportedLocale): string[] {
  return fields.map(field => {
    switch (field.field) {
      case 'version':
        return fill(text.changedField, { field: text.fieldVersion, from: field.from ?? text.unknown, to: field.to ?? text.unknown })
      case 'contextLength':
        return fill(text.changedField, {
          field: text.fieldContext,
          from: field.from === null ? text.unknown : formatNumber(locale, field.from),
          to: field.to === null ? text.unknown : formatNumber(locale, field.to),
        })
      case 'efforts':
        return fill(text.changedField, { field: text.fieldEfforts, from: levelsOf(field.from, text), to: levelsOf(field.to, text) })
      case 'fast':
        return fill(text.changedField, { field: text.fieldFast, from: yesNo(field.from, text), to: yesNo(field.to, text) })
      case 'learns':
        return fill(text.changedField, { field: text.fieldLearns, from: field.from ? text.yes : text.no, to: field.to ? text.yes : text.no })
    }
  })
}

function comparisonLines(comparison: NonNullable<ModelDefaultComparison['comparison']>, text: ModelSuggestionsText, locale: SupportedLocale): string[] {
  const lines: string[] = []
  const { contextLength, efforts, fast, learns, pricingNote, version } = comparison
  if (contextLength.from !== contextLength.to) {
    const from = contextLength.from === null ? text.unknown : formatNumber(locale, contextLength.from)
    const to = contextLength.to === null ? text.unknown : formatNumber(locale, contextLength.to)
    const delta = contextLength.delta === null ? '' : ` (${contextLength.delta > 0 ? '+' : ''}${formatNumber(locale, contextLength.delta)})`
    lines.push(fill(text.comparisonContext, { from, to, delta }))
  }
  if (efforts.added.length) lines.push(fill(text.comparisonEffortsAdded, { levels: efforts.added.join(', ') }))
  if (efforts.removed.length) lines.push(fill(text.comparisonEffortsRemoved, { levels: efforts.removed.join(', ') }))
  if (fast.from !== fast.to) lines.push(fill(text.comparisonFast, { from: yesNo(fast.from, text), to: yesNo(fast.to, text) }))
  if (learns.from !== learns.to) lines.push(fill(text.comparisonLearns, { from: learns.from ? text.yes : text.no, to: learns.to ? text.yes : text.no }))
  if (version.from !== version.to) lines.push(fill(text.comparisonVersion, { from: version.from ?? text.unknown, to: version.to ?? text.unknown }))
  if (pricingNote.from !== pricingNote.to) lines.push(fill(text.comparisonPricing, { from: pricingNote.from ?? text.unknown, to: pricingNote.to ?? text.unknown }))
  return lines
}

function unavailableReason(comparison: ModelDefaultComparison, text: ModelSuggestionsText): string {
  const template = comparison.unavailable === 'not-manual' ? text.comparisonNotManual
    : comparison.unavailable === 'same-as-default' ? text.comparisonSameAsDefault
      : comparison.unavailable === 'default-not-in-catalog' ? text.comparisonNotListed
        : text.comparisonAmbiguous
  return fill(template, { model: comparison.defaultModel })
}

function factLines(facts: ModelFacts, requiresConsent: boolean, discoveredAt: string, text: ModelSuggestionsText, locale: SupportedLocale): string[] {
  const lines = [
    facts.contextLength === null ? text.contextUnknown : fill(text.context, { count: formatNumber(locale, facts.contextLength) }),
    facts.efforts.length ? fill(text.thinking, { levels: facts.efforts.join(', ') }) : text.thinkingNone,
  ]
  if (facts.fast !== null) lines.push(fill(text.fast, { value: facts.fast ? text.yes : text.no }))
  if (facts.version) lines.push(fill(text.version, { value: facts.version }))
  if (facts.pricingNote) lines.push(fill(text.pricing, { value: facts.pricingNote }))
  if (facts.releasedAt) lines.push(fill(text.released, { date: formatMoment(locale, facts.releasedAt) }))
  lines.push(requiresConsent ? text.trains : text.noTrains)
  if (discoveredAt) lines.push(fill(text.found, { time: formatMoment(locale, discoveredAt) }))
  return lines
}

/**
 * "New models": a non-consuming count badge, the waiting suggestions with their verified facts and comparison, and
 * the user's Use it / Ignore / Snooze / Dismiss / Dismiss all decisions.
 */
export function ModelSuggestions({ pollMs = 60_000, defaultOpen = false, onChanged, use, labels }: ModelSuggestionsProps) {
  const api = useApi()
  const { locale, t } = useI18n()
  const localized = Object.fromEntries(Object.entries(MODEL_SUGGESTION_TEXT).map(([key, value]) => [key, t(value)])) as unknown as ModelSuggestionsText
  const text: ModelSuggestionsText = { ...localized, ...labels }
  const titleId = useId()
  const live = useRef(true), section = useRef<HTMLElement>(null)
  const [open, setOpen] = useState(defaultOpen)
  const [summary, setSummary] = useState<ModelSuggestionSummaryAnswer>()
  const [summaryProblem, setSummaryProblem] = useState('')
  const [checking, setChecking] = useState(false)
  const [list, setList] = useState<ModelSuggestionsAnswer>()
  const [listLoading, setListLoading] = useState(false)
  const [listProblem, setListProblem] = useState('')
  const [decided, setDecided] = useState<ModelSuggestionStateView>()
  const [busy, setBusy] = useState('')
  const [actionProblem, setActionProblem] = useState('')
  const [said, setSaid] = useState('')
  const summaryRound = useRef(0), listRound = useRef(0), stateRound = useRef(0), actionRound = useRef(0)
  const busyRef = useRef(false)
  const reads = useRef(new Set<AbortController>())
  const abortReads = () => { for (const read of reads.current) read.abort(); reads.current.clear() }
  async function read<T>(request: (signal: AbortSignal) => Promise<T>) {
    const controller = new AbortController(); reads.current.add(controller)
    try { return await request(controller.signal) } finally { reads.current.delete(controller) }
  }
  const opensWithDefault = useRef(defaultOpen)
  const boundApi = useRef(api)

  useEffect(() => {
    live.current = true
    return () => { live.current = false; abortReads(); actionRound.current++; summaryRound.current++; listRound.current++; stateRound.current++ }
  }, [])

  // Another workspace brings another bound api: nothing of the previous workspace's cards, summary or decisions may
  // stay on screen, and answers already in flight for it are dropped by the round counters.
  useEffect(() => {
    if (boundApi.current === api) return
    boundApi.current = api
    abortReads(); summaryRound.current++; listRound.current++; stateRound.current++; actionRound.current++; busyRef.current = false
    setSummary(undefined); setSummaryProblem(''); setChecking(false)
    setList(undefined); setListProblem(''); setListLoading(false); setDecided(undefined)
    setActionProblem(''); setSaid(''); setBusy('')
    if (open) { opensWithDefault.current = false; void loadList() }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [api])

  // The badge reads only the non-consuming summary: polling it never swallows a notice.
  async function loadSummary() {
    const round = ++summaryRound.current
    setChecking(true)
    try {
      const next = await read(signal => api.modelSuggestionsSummary(signal))
      if (live.current && round === summaryRound.current) { setSummary(next); setSummaryProblem('') }
    } catch (error) {
      if (live.current && round === summaryRound.current) setSummaryProblem(errorMessage(error))
    } finally {
      if (live.current && round === summaryRound.current) setChecking(false)
    }
  }
  useEffect(() => {
    void loadSummary()
    if (pollMs <= 0) return
    const timer = setInterval(() => void loadSummary(), pollMs)
    return () => clearInterval(timer)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [api, pollMs])

  async function loadState() {
    const round = ++stateRound.current
    try {
      const next = await read(signal => api.modelSuggestionState(signal))
      if (live.current && round === stateRound.current) setDecided(next)
    } catch {
      // The decided list is secondary; the suggestion list above carries the errors that matter.
    }
  }

  // The persisted daemon list is authoritative, including a temporarily unavailable model disappearing.
  async function loadList() {
    const round = ++listRound.current
    setListLoading(true)
    setListProblem(''); setActionProblem('')
    try {
      const next = await read(signal => api.modelSuggestions(signal))
      if (!live.current || round !== listRound.current) return
      const muted = verifiedMuted(next.mutedProviders)
      if (!muted || next.suggestions.some(one => muted.includes(one.provider))) throw new Error(text.providerResponseInvalid)
      setList(next)
      summaryRound.current++; setChecking(false); setSummaryProblem('')
      setSummary(summaryFor(next))
      void loadState()
    } catch (error) {
      if (live.current && round === listRound.current) { setList(undefined); setListProblem(errorMessage(error)) }
    } finally {
      if (live.current && round === listRound.current) setListLoading(false)
    }
  }

  useEffect(() => {
    if (!open) return
    if (opensWithDefault.current) { opensWithDefault.current = false; void loadList(); return }
    void loadList()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open])

  // The notice in the bell leads here.
  useEffect(() => { if (openedModels.take()) { setOpen(true); section.current?.scrollIntoView?.({ block: 'start' }) } }, [])
  // The comparison and the places of "Use it" are about the choice of now.
  const chosenNow = JSON.stringify([use?.settings.routingMode, use?.settings.defaultProvider]), comparedWith = useRef(chosenNow)
  useEffect(() => {
    if (comparedWith.current === chosenNow) return
    comparedWith.current = chosenNow
    if (open) void loadList(); else void loadSummary()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chosenNow])

  const changeOf = (item: ModelSuggestion, { places, from, to }: ModelSwitch) => fill(text.changedField, {
    field: places.map(place => place === 'default' ? text.placeDefault : t(ROLES.find(([role]) => role === place)![1])).join(', '),
    from: from === 'solum-local' ? t('No model') : use!.nameOf(from), to: to === item.modelId ? nameOf(item) : use!.nameOf(to),
  })
  async function useIt(item: ModelSuggestion, change: ModelSwitch) {
    if (busyRef.current || listLoading || listProblem || actionProblem || !use) return
    const mine = ++actionRound.current; busyRef.current = true
    const current = () => live.current && boundApi.current === api && mine === actionRound.current
    setActionProblem(''); setSaid('')
    setBusy('use:' + item.id)
    try {
      const { settings } = await api.useModelSuggestion(decisionOf(item), change)
      if (!current()) return
      const next = list && { ...list, suggestions: list.suggestions.filter(one => one.id !== item.id) }
      if (next) { summaryRound.current++; setChecking(false); setList(next); setSummary(summaryFor(next)) }
      setSaid(fill(text.saidUse, { model: nameOf(item), change: changeOf(item, change) }))
      use.used(settings)
      onChanged?.()
    } catch (error) {
      if (current()) setActionProblem(errorMessage(error))
    } finally {
      if (current()) { busyRef.current = false; setBusy('') }
    }
  }

  async function tryIt(item: ModelSuggestion) {
    if (busyRef.current || listLoading || listProblem || actionProblem || !use?.tryIt) return
    const mine = ++actionRound.current; busyRef.current = true
    const current = () => live.current && boundApi.current === api && mine === actionRound.current
    setActionProblem(''); setSaid('')
    setBusy('try:' + item.id)
    try {
      const { modelId } = await api.tryModelSuggestion(decisionOf(item))
      if (current()) use.tryIt(modelId)
    } catch (error) {
      if (current()) setActionProblem(errorMessage(error))
    } finally {
      if (current()) { busyRef.current = false; setBusy('') }
    }
  }

  const toggle = () => {
    if (busyRef.current) return
    setActionProblem(''); setSaid('')
    setOpen(previous => !previous)
  }

  async function decide(kind: 'ignore' | 'snooze' | 'dismiss', item: ModelSuggestion) {
    if (busyRef.current || listLoading || listProblem || actionProblem) return
    const mine = ++actionRound.current; busyRef.current = true
    const current = () => live.current && boundApi.current === api && mine === actionRound.current
    setActionProblem(''); setSaid('')
    setBusy(kind + ':' + item.id)
    try {
      const body = decisionOf(item)
      if (kind === 'ignore') await api.ignoreModelSuggestion(body)
      else if (kind === 'snooze') await api.snoozeModelSuggestion(body)
      else await api.dismissModelSuggestion(body)
      if (!current()) return
      const next = list && { ...list, suggestions: list.suggestions.filter(one => one.id !== item.id) }
      if (next) { summaryRound.current++; setChecking(false); setList(next); setSummary(summaryFor(next)) }
      setSaid(fill(kind === 'ignore' ? text.saidIgnore : kind === 'snooze' ? text.saidSnooze : text.saidDismiss, { model: nameOf(item) }))
      void loadState()
      onChanged?.()
    } catch (error) {
      if (current()) setActionProblem(errorMessage(error))
    } finally {
      if (current()) { busyRef.current = false; setBusy('') }
    }
  }

  async function dismissAll() {
    if (busyRef.current || listLoading || listProblem || actionProblem || !list || !list.suggestions.length) return
    const mine = ++actionRound.current; busyRef.current = true
    const current = () => live.current && boundApi.current === api && mine === actionRound.current
    setActionProblem(''); setSaid('')
    setBusy('all')
    try {
      const count = list.suggestions.length
      await api.dismissAllModelSuggestions(list.suggestions.map(decisionOf))
      if (!current()) return
      const next = { ...list, suggestions: [] }; summaryRound.current++; setChecking(false); setList(next); setSummary(summaryFor(next))
      setSaid(fill(text.saidDismissAll, { count }))
      void loadState()
      onChanged?.()
    } catch (error) {
      if (current()) setActionProblem(errorMessage(error))
    } finally {
      if (current()) { busyRef.current = false; setBusy('') }
    }
  }

  async function showAgain(entry: ModelSuggestionStateView['entries'][number]) {
    if (busyRef.current || listLoading || listProblem || actionProblem) return
    const mine = ++actionRound.current; busyRef.current = true
    const current = () => live.current && boundApi.current === api && mine === actionRound.current
    setActionProblem(''); setSaid('')
    setBusy('show:' + entry.provider + ':' + entry.modelId)
    try {
      const answer = await api.unignoreModelSuggestion({ provider: entry.provider, modelId: entry.modelId })
      if (!current()) return
      if (answer.reopened) {
        setSaid(fill(text.saidShowAgain, { model: entry.modelId }))
        await loadList()
        if (current()) onChanged?.()
      } else {
        void loadState()
        onChanged?.()
      }
    } catch (error) {
      if (current()) setActionProblem(errorMessage(error))
    } finally {
      if (current()) { busyRef.current = false; setBusy('') }
    }
  }

  async function providerNotice(provider: string, mute: boolean) {
    if (busyRef.current || listLoading || listProblem || actionProblem || !list || !list.enabled || !providerId(provider)) return
    if (mute ? !list.suggestions.some(item => item.provider === provider && item.actions.includes('mute_provider')) : !list.mutedProviders.includes(provider)) return
    const mine = ++actionRound.current; busyRef.current = true
    const current = () => live.current && boundApi.current === api && mine === actionRound.current
    setActionProblem(''); setSaid(''); setBusy((mute ? 'mute:' : 'resume:') + provider)
    try {
      const answer = await read(signal => mute ? api.muteModelNotices(provider, signal) : api.resumeModelNotices(provider, signal))
      if (!current()) return
      const muted = verifiedMuted(answer?.state?.mutedProviders)
      if (!muted || muted.includes(provider) !== mute) throw new Error(text.providerResponseInvalid)
      // An acknowledged mute removes the provider's waiting cards immediately. Refresh the authoritative catalog;
      // never recreate a previously muted card locally. No model/default/route change is invoked here.
      const next = { ...list, mutedProviders: muted, suggestions: list.suggestions.filter(item => !muted.includes(item.provider)) }
      summaryRound.current++; setChecking(false); setList(next); setSummary(summaryFor(next))
      setSaid(fill(mute ? text.saidMuted : text.saidResumed, { provider }))
      await loadList()
      if (current()) onChanged?.()
    } catch {
      if (current()) setActionProblem(text.providerResponseInvalid)
    } finally {
      if (current()) { busyRef.current = false; setBusy('') }
    }
  }

  // While the list is open its undecided cards are the count; closed, only the non-consuming summary counts.
  const count = open && list ? list.suggestions.length : summary?.count ?? 0
  const badgeLabel = fill(text.badgeLabel, { count })
  const muted = verifiedMuted(list?.mutedProviders ?? summary?.mutedProviders) ?? []
  const providers = [...new Set(list?.suggestions.filter(item => providerId(item.provider) && item.actions.includes('mute_provider')).map(item => item.provider) ?? [])].filter(provider => !muted.includes(provider))
  const enabled = list ? list.enabled : summary?.enabled
  const baseline = list ? list.baseline : summary?.baseline ?? false
  const summaryPending = checking && !summary && !summaryProblem

  return <section ref={section} className="settings-group model-suggestions" aria-labelledby={titleId}>
    <h3 id={titleId}>{text.title}
      {count > 0 && <span className="model-suggestions-badge" role="status" aria-label={badgeLabel}><StatusPill tone="info">{fill(text.badge, { count })}</StatusPill></span>}
    </h3>
    <div className="settings-group-body"><div className="settings-list">
      <div className="local-model-head">
        <p className="muted">{text.description}</p>
        <button type="button" className="btn" aria-expanded={open} disabled={!!busy || (checking && !summary && !open && !summaryProblem)}
          onClick={toggle}>{open ? text.close : count > 0 ? fill(text.review, { count }) : text.check}</button>
      </div>
      {summaryPending && !open && <p role="status" className="muted">{text.checking}</p>}
      {!open && summaryProblem && <p role="alert">{text.summaryError}{' '}{summaryProblem}
        <button type="button" className="btn" disabled={checking} onClick={() => void loadSummary()}>{text.retry}</button></p>}
      {!open && !summaryProblem && enabled === false && <p className="muted">{text.detectionOff}</p>}
      {!open && !summaryProblem && enabled !== false && summary && count === 0 && <p className="muted">{baseline ? text.baseline : text.empty}</p>}
      {!open && muted.length > 0 && <p className="muted">{fill(text.muted, { providers: muted.join(', ') })}</p>}

      {open && <>
        <div className="local-model-head model-suggestions-actions">
          <button type="button" className="btn" disabled={listLoading || !!busy} onClick={() => void loadList()}>{text.checkAgain}</button>
          <button type="button" className="btn" disabled={!list || !list.suggestions.length || listLoading || !!busy || !!actionProblem} onClick={() => void dismissAll()}>{text.dismissAll}</button>
        </div>
        {listLoading && !list && <p role="status" className="muted">{text.loading}</p>}
        {listProblem && <p role="alert">{text.listError}{' '}{listProblem}
          <button type="button" className="btn" disabled={listLoading} onClick={() => void loadList()}>{text.retry}</button></p>}
        {actionProblem && <p role="alert">{text.actionError}{' '}{actionProblem}</p>}
        {said && <p role="status">{said}</p>}
        {!!list?.unanswered?.length && <p className="muted">{fill(text.unanswered, { providers: list.unanswered.join(', ') })}</p>}
        {list && list.enabled === false && <p className="muted">{text.detectionOff}</p>}
        {list && list.enabled !== false && list.suggestions.length === 0 && <p className="muted">{list.baseline ? text.baseline : text.empty}</p>}
        {list && list.suggestions.length > 0 && <ul className="local-models" aria-label={text.title}>
          {list.suggestions.map(item => {
            const name = nameOf(item)
            const changed = item.changedFields && item.changedFields.length > 0 ? changedLines(item.changedFields, text, locale) : []
            const comparison = item.comparison.comparison
            const compared = comparison ? comparisonLines(comparison, text, locale) : []
            const switches = use ? modelSwitches(use.settings, { modelId: item.modelId, fast: item.facts.fast === true }) : []
            const already = use && (use.settings.routingMode === 'manual' ? [use.settings.defaultProvider] : Object.values(use.settings.taskOverrides)).includes(item.modelId)
            const other = switches[0]?.places[0] === 'default' && switches[0].from.split('/')[0] !== item.modelId.split('/')[0]
            return <li key={item.id} className="local-model" aria-label={name}>
              <div className="local-model-head">
                <strong>{name}</strong>
                <StatusPill tone="info">{item.providerName ?? item.provider}</StatusPill>
                {item.requiresConsent && <StatusPill tone="warning">{text.consentBadge}</StatusPill>}
              </div>
              {item.facts.name && <p className="muted">{item.modelId}</p>}
              {changed.length > 0 && <div className="model-suggestions-changed">
                <h4>{text.changedTitle}</h4>
                <ul>{changed.map(line => <li key={line}>{line}</li>)}</ul>
              </div>}
              <p className="muted">{factLines(item.facts, item.requiresConsent, item.discoveredAt, text, locale).join(' · ')}</p>
              {comparison
                ? <div className="model-suggestions-comparison">
                  <h4>{fill(text.comparisonTitle, { model: item.comparison.defaultModel })}</h4>
                  {compared.length > 0 ? <ul>{compared.map(line => <li key={line}>{line}</li>)}</ul> : <p className="muted">{text.comparisonSame}</p>}
                </div>
                : <p className="muted">{unavailableReason(item.comparison, text)}</p>}
              {item.requiresConsent && <p>{text.consentNote}</p>}
              {vendorOf(item.provider) && <p>{text.ownKey}</p>}
              {switches.map(change => <p key={change.from} className="break-words">{changeOf(item, change)}</p>)}
              {use && !switches.length && <p className="muted">{already ? text.useAlready : text.useNowhere}</p>}
              <div className="local-model-actions">
                {switches.map((change, index) => <button key={change.from} type="button" className={index ? 'btn' : 'btn primary'} disabled={!!busy || listLoading || !!listProblem || !!actionProblem}
                  aria-label={fill(text.useLabel, { model: item.modelId, change: changeOf(item, change) })} onClick={() => use!.pick(change.to, () => void useIt(item, change))}>
                  {other ? text.useDefault : switches.length > 1 ? fill(text.useInstead, { model: use!.nameOf(change.from) }) : text.use}</button>)}
                {use?.tryIt && !already && <button type="button" className={switches.length ? 'btn' : 'btn primary'} disabled={!!busy || listLoading || !!listProblem || !!actionProblem}
                  aria-label={fill(text.tryLabel, { model: item.modelId })} onClick={() => use.pick(item.modelId, () => void tryIt(item))}>{text.tryIt}</button>}
                <button type="button" className={switches.length || use?.tryIt && !already ? 'btn' : 'btn primary'} disabled={!!busy || listLoading || !!listProblem || !!actionProblem}
                  aria-label={fill(text.ignoreLabel, { model: item.modelId })} onClick={() => void decide('ignore', item)}>{text.ignore}</button>
                <button type="button" className="btn" disabled={!!busy || listLoading || !!listProblem || !!actionProblem}
                  aria-label={fill(text.snoozeLabel, { model: item.modelId })} onClick={() => void decide('snooze', item)}>{text.snooze}</button>
                <button type="button" className="btn" disabled={!!busy || listLoading || !!listProblem || !!actionProblem}
                  aria-label={fill(text.dismissLabel, { model: item.modelId })} onClick={() => void decide('dismiss', item)}>{text.dismiss}</button>
              </div>
            </li>
          })}
        </ul>}
        {muted.length > 0 && <p className="muted">{fill(text.muted, { providers: muted.join(', ') })}</p>}
        {list?.enabled && (providers.length > 0 || muted.length > 0) && <div className="space-y-2">
          <p className="muted">{text.providerNoticeScope}</p>
          <div className="local-model-actions">
            {providers.map(provider => <button key={'mute:'+provider} type="button" className="btn" disabled={!!busy || listLoading || !!listProblem || !!actionProblem} onClick={() => void providerNotice(provider, true)}>{fill(text.muteProvider, {provider})}</button>)}
            {muted.map(provider => <button key={'resume:'+provider} type="button" className="btn" disabled={!!busy || listLoading || !!listProblem || !!actionProblem} onClick={() => void providerNotice(provider, false)}>{fill(text.resumeProvider, {provider})}</button>)}
          </div>
        </div>}
        {decided && decided.entries.length > 0 && <div className="model-suggestions-decided">
          <h4>{text.decidedTitle}</h4>
          <ul className="local-models">{decided.entries.map(entry => <li key={entry.provider + ':' + entry.modelId} className="local-model">
            <div className="local-model-head">
              <strong>{entry.modelId}</strong>
              <span className="muted">{entry.provider}</span>
              <StatusPill tone={entry.status === 'snoozed' && entry.expired ? 'warning' : 'neutral'}>
                {entry.status === 'ignored' ? text.statusIgnored : entry.status === 'dismissed' ? text.statusDismissed
                  : entry.expired || !entry.snoozedUntil ? text.statusSnoozeEnded
                    : fill(text.statusSnoozed, { until: formatMoment(locale, entry.snoozedUntil) })}
              </StatusPill>
              <button type="button" className="btn" disabled={!!busy || listLoading || !!listProblem || !!actionProblem}
                aria-label={fill(text.showAgainLabel, { model: entry.modelId })} onClick={() => void showAgain(entry)}>{text.showAgain}</button>
            </div>
          </li>)}
          </ul>
        </div>}
      </>}
    </div></div>
  </section>
}
