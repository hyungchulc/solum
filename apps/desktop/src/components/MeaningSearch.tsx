import { useCallback, useEffect, useRef, useState } from 'react'
import { OPENAI_EMBEDDING_MODEL_IDS, MEANING_SOURCES, meaningAgreed, meaningChoice, meaningConsent, type MeaningSource } from '../../../../packages/core/src/memory/meaningOptions'
import { sameModel } from '../../../../packages/core/src/models/modelName'
import type { LocalModel, LocalModels as Inventory } from '../../../../packages/core/src/models/localModels'
import type { MeaningReply, SettingsPatch, SolumSettings } from '../api'
import { formatDate, formatNumber, intlLocale, useI18n, type MessageKey } from '../i18n'
import { errorMessage } from './ui'
import { useApi } from '../workspace'
import { Row } from './settingsParts'
import { MEANING_PROBLEMS } from './meaningProblem'

/** For Korean and English together. See docs/blueprint.md. */
const SUGGESTED_EMBEDDING = 'bge-m3'
const SOURCE_LABELS: Record<MeaningSource, MessageKey> = { pages: 'Memory pages', records: 'Records', captures: 'Captures' }
const CHOICES: readonly { value: 'off' | 'local' | 'openai'; label: MessageKey }[] = [
  { value: 'off', label: 'Off' }, { value: 'local', label: 'On this computer' }, { value: 'openai', label: 'OpenAI' },
]

/**
 * Settings → Memory → Search by meaning, with one choice: Off, a model in Ollama on this computer, or OpenAI's embeddings
 * with the stored key. OpenAI is never asked before the user agreed to exactly what goes out, and the estimate tells how
 * much text that is and what it costs.
 */
export function MeaningSearch({ settings, save, busy, onData }: {
  settings: SolumSettings; save: (patch: SettingsPatch) => Promise<boolean>; busy: boolean; onData?: () => Promise<void>
}) {
  const api = useApi(), { t, locale } = useI18n()
  const choice = meaningChoice(settings), model = settings.memory.openaiEmbedding
  const sources = MEANING_SOURCES.filter((source) => settings.memory.openaiEmbeddingSources.includes(source))
  const agreed = meaningAgreed(settings), embeddingModel = settings.memory.embeddingModel
  const [reply, setReply] = useState<MeaningReply>()
  const [local, setLocal] = useState<Inventory>()
  const [failure, setFailure] = useState(''), [said, setSaid] = useState('')
  const [acting, setActing] = useState(false)
  const round = useRef(0), live = useRef(true)
  useEffect(() => { live.current = true; return () => { live.current = false } }, [])

  const load = useCallback(async () => {
    const mine = ++round.current
    try {
      const next = await api.meaning(model || undefined, sources)
      if (live.current && mine === round.current) { setReply(next); setFailure('') }
    } catch (error) {
      if (live.current && mine === round.current) setFailure(errorMessage(error))
    }
  }, [api, model, sources.join(',')])

  useEffect(() => { void load() }, [load, settings.memory.openaiEmbeddingAgreed, choice])
  // While the index is being built, how far it came is shown as it goes.
  useEffect(() => {
    if (!reply || reply.status.state !== 'building' || !agreed) return
    const timer = setInterval(() => void load(), 2500)
    return () => clearInterval(timer)
  }, [reply, agreed, load])
  useEffect(() => {
    if (choice !== 'local') return
    let over = false
    void api.localModels().then(({ local: next }) => { if (!over) setLocal(next) }, () => {})
    return () => { over = true }
  }, [api, choice])

  const act = async (work: () => Promise<boolean | void>) => {
    if (acting || busy) return
    setActing(true); setSaid(''); setFailure('')
    try { await work() } catch (error) { setFailure(errorMessage(error)) } finally { setActing(false) }
  }
  const choose = (next: 'off' | 'local' | 'openai') => act(async () => {
    if (next === 'off') { await save({ memory: { embeddingModel: '', openaiEmbedding: '', openaiEmbeddingAgreed: '' } }); return }
    if (next === 'local') {
      const installed = (local?.models ?? []).find((each) => each.location === 'this-computer' && each.capabilities?.includes('embedding'))
      await save({ memory: { openaiEmbedding: '', openaiEmbeddingAgreed: '', embeddingModel: embeddingModel || installed?.name || SUGGESTED_EMBEDDING } })
      return
    }
    await save({ memory: { openaiEmbedding: model || OPENAI_EMBEDDING_MODEL_IDS[0] } })
  })
  const pickModel = (next: string) => act(async () => { await save({ memory: { openaiEmbedding: next } }) })
  const pickEmbedding = (next: string) => act(async () => { await save({ memory: { embeddingModel: next } }) })
  const toggleSource = (source: MeaningSource, on: boolean) => act(async () => {
    const next = MEANING_SOURCES.filter((each) => each === source ? on : sources.includes(each))
    await save({ memory: { openaiEmbeddingSources: [...next] } })
  })
  const agree = () => act(async () => {
    if (!model) return
    // Exactly the model and the places that the estimate on the screen was for.
    await save({ memory: { openaiEmbeddingAgreed: meaningConsent(model, sources) } })
    await load()
    await onData?.()
  })
  const downloadSmall = () => act(async () => {
    setSaid('')
    const now = (await api.localModels()).local
    if (!now.endpoint || !now.generation) { setSaid(t('Ollama is not ready, so nothing was started.')); return }
    await api.getModel(SUGGESTED_EMBEDDING, undefined, { endpoint: now.endpoint, generation: now.generation, allowInitialPull: true })
    setSaid(t('Started getting {model} in Ollama. Its progress is under Local models in Ollama.', { model: SUGGESTED_EMBEDDING }))
  })

  const models = local?.models ?? []
  const installed = models.filter((each): each is LocalModel => each.location === 'this-computer')
  const embeddings = installed.filter((each) => each.capabilities?.includes('embedding') || (embeddingModel && sameModel(each.name, embeddingModel)))
  const chosenLocal = models.find((each) => sameModel(each.name, embeddingModel)), missingLocal = !!embeddingModel && !!local?.state && local.state === 'ready' && !chosenLocal
  const estimate = reply?.estimate
  const money = (value: number) => new Intl.NumberFormat(intlLocale(locale), { style: 'currency', currency: 'USD', maximumFractionDigits: value < 0.01 ? 4 : 2 }).format(value)

  return <>
    <Row label={t('Search by meaning')} id="settings-memory-searchByMeaning" hint={t('Finds memory pages, records and captures by what they say, not only by their words.')}>
      <div className="segments" role="radiogroup" aria-label={t('Search by meaning')}>
        {CHOICES.map(({ value, label }) => <button key={value} type="button" role="radio" aria-checked={choice === value} disabled={acting || busy} onClick={() => choice !== value && void choose(value)}>{t(label)}</button>)}
      </div>
    </Row>
    {choice === 'local' && <>
      <Row label={t('Model in Ollama')} id="settings-memory-embeddingModel" hint={t('Compares your pages in memory with what you look for. Only a model on this computer gets them.')}>
        <div className="flex flex-wrap items-center gap-2">
          <select id="settings-memory-embeddingModel" aria-label={t('Model in Ollama')} value={embeddingModel} disabled={acting || busy} onChange={(event) => void pickEmbedding(event.target.value)}>
            <option value="">{t('Off')}</option>
            {[...new Set([...(embeddingModel ? [chosenLocal?.name ?? embeddingModel] : []), ...embeddings.map((each) => each.name)])].map((each) => <option key={each} value={each}>{each}</option>)}
          </select>
          {(!embeddings.length || missingLocal) && <button type="button" className="btn" disabled={acting || busy} onClick={() => void downloadSmall()}>{t('Get a small one: {model}', { model: SUGGESTED_EMBEDDING })}</button>}
        </div>
      </Row>
      {missingLocal && <p role="alert" className="settings-list">{t('“{model}” is chosen but not downloaded, so nothing is found by meaning.', { model: embeddingModel })}</p>}
      {chosenLocal && chosenLocal.location !== 'this-computer' && <p role="alert" className="settings-list">{t('“{model}” does not run on this computer, so Solum does not use it.', { model: embeddingModel })}</p>}
    </>}
    {choice === 'openai' && <>
      <Row label={t('Model')} id="settings-memory-openaiEmbedding" hint={t('Sent to OpenAI with the key that is stored under Models.')}>
        <select id="settings-memory-openaiEmbedding" aria-label={t('OpenAI embedding model')} value={model} disabled={acting || busy} onChange={(event) => void pickModel(event.target.value)}>
          {OPENAI_EMBEDDING_MODEL_IDS.map((id) => <option key={id} value={id}>{id}</option>)}
        </select>
      </Row>
      <div className="settings-list">
        <p className="muted">{reply?.key.ready ? t('Uses your stored OpenAI API key: {name}', { name: reply.key.label ?? reply.key.vendor }) : t('Add an OpenAI API key under Models in the settings first. Nothing goes out without it.')}</p>
      </div>
      {!agreed && <div className="settings-list settings-confirm" aria-label={t('Before OpenAI gets anything')}>
        <h4>{t('Before it begins')}</h4>
        <p>{t('Your memory pages, records and captures go to OpenAI once, and later each new or changed one, and each search. Choose what belongs to it:')}</p>
        <div role="group" aria-label={t('What goes to OpenAI')}>
          {MEANING_SOURCES.map((source) => <label key={source} className="flex gap-2 items-center">
            <input type="checkbox" checked={sources.includes(source)} disabled={acting || busy} onChange={(event) => void toggleSource(source, event.target.checked)}/>
            <span>{t(SOURCE_LABELS[source])}</span>
          </label>)}
        </div>
        {!sources.includes('captures') && <p>{t('Captures are not part of it until you choose them.')}</p>}
        <p>{t('Lines that stay on this computer, captures of excluded apps, and anything while Solum is incognito never go out.')}</p>
        {estimate ? <p role="status" data-testid="meaning-estimate">
          {t('What it costs: about {tokens} tokens, about {usd}.', { tokens: formatNumber(locale, estimate.tokens), usd: money(estimate.usd) })}{' '}
          {t('At {price} per million tokens, as of {date}.', { price: money(estimate.usdPerMillionTokens), date: formatDate(locale, reply!.estimate.priceDate) })}{' '}
          {t('It counts against the monthly budget and is listed under what leaves the computer.')}
        </p> : <p className="muted" role="status">{t('Counting the text that would go out…')}</p>}
        {!!reply?.key.ready && <div><button type="button" className="btn primary" disabled={acting || busy || !estimate} onClick={() => void agree()}>{t('Agree and turn on')}</button></div>}
      </div>}
      {agreed && <div className="settings-list">
        <p role="status">{t('You agreed to exactly this: {consent}.', { consent: t('{model} for {sources}', { model, sources: sources.map((source) => t(SOURCE_LABELS[source])).join(', ') }) })}</p>
        <p>{reply?.status.state === 'ready' ? t('Ready. Search by meaning compares with {model}.', { model: reply.status.searchModel ?? model })
          : reply?.status.state === 'building' ? t('Preparing the index: {ready} of {total} texts.', { ready: formatNumber(locale, reply.status.ready), total: formatNumber(locale, reply.status.total || reply.status.ready) })
            : reply?.status.state === 'paused' || reply?.status.state === 'error' ? t('Paused. Search by words answers meanwhile.') : t('Waiting to begin.')}</p>
        {reply?.status.searchModel && reply.status.searchModel !== `openai/${model}` && <p className="muted">{t('Until the new index is complete, the earlier one answers searches.')}</p>}
        {reply?.status.problemCode && <p role="alert">{t(MEANING_PROBLEMS[reply.status.problemCode])}</p>}
        <p className="muted">{t('A search goes by words instead when there is no network or the key does not work any more, and says so in one line. When it is switched off, the vectors are deleted.')}</p>
        {!!reply && <p className="muted">{t('{count} texts sent to OpenAI since Solum started.', { count: formatNumber(locale, reply.status.sent) })}</p>}
      </div>}
    </>}
    {failure && <p role="alert" className="settings-list">{failure}</p>}
    {said && <p role="status" className="settings-list">{said}</p>}
  </>
}
