import { useEffect, useRef, useState } from 'react'
import { RefreshCw } from 'lucide-react'
import type { ModelReferenceKind, ModelReferenceSummary } from '../../../../packages/core/src/models/modelDeletionGuard'
import type { LocalModel, LocalModels as Inventory, ModelDownload } from '../../../../packages/core/src/models/localModels'
import { OLLAMA_REGISTRY, parseModelName, sameModel, usesOfModel, type ModelUse } from '../../../../packages/core/src/models/modelName'
import type { SettingsPatch, SolumSettings } from '../api'
import { formatDate, formatNumber, useI18n, type MessageKey } from '../i18n'
import { errorText } from '../i18n/said'
import { useApi } from '../workspace'
import { formatBytes } from './StoragePanel'
import { errorMessage, StatusPill, useAction } from './ui'

const RUNNING_MS = 1000, IDLE_MS = 5000
/** For Korean and English together. See docs/blueprint.md. */
const SUGGESTED_EMBEDDING = 'bge-m3'
const EXAMPLE = 'gemma3:4b'
const USES = {
  default: 'Default provider', auto: 'The list of Auto', embedding: 'Search by meaning', chat: 'Chat', coding: 'Coding', analysis: 'Analysis', quick_lookup: 'Quick Lookup', local_private: 'Local & Private',
} satisfies Record<ModelUse, MessageKey>
const REFERENCE_LABELS = { settings: 'Settings', home_conversation: 'Home', conversations: 'Chats', waiting_messages: 'Waiting', scheduled_jobs: 'Scheduled jobs', tasks: 'Tasks', answer_cases: 'Saved cases', earlier_conversations: 'Earlier conversations' } satisfies Record<ModelReferenceKind, MessageKey>
type VerifiedReferences = Pick<ModelReferenceSummary,'total'|'counts'|'complete'>
const REFERENCE_KINDS = Object.keys(REFERENCE_LABELS) as ModelReferenceKind[]
const nonNegative = (value:unknown): value is number => typeof value==='number' && Number.isSafeInteger(value) && value>=0
const object = (value:unknown): value is Record<string,unknown> => typeof value==='object' && value!==null && !Array.isArray(value)
const code = (value:unknown): value is string => typeof value==='string' && value.length>0 && value.length<=300 && !/[\p{C}]/u.test(value)

/** The preflight is only a display gate; the daemon remains authoritative for actual deletion. A partial or
 * internally inconsistent reply cannot be treated as proof of zero references, even when it says complete. */
function verifiedReferences(value:unknown, model:string):VerifiedReferences|undefined {
  if(!object(value)||typeof value.model!=='string'||!sameModel(value.model,model)||!nonNegative(value.total)||typeof value.complete!=='boolean')return
  const {counts,locations,unread,total,complete}=value
  if(!object(counts)||Object.keys(counts).length!==REFERENCE_KINDS.length||!REFERENCE_KINDS.every(kind=>Object.hasOwn(counts,kind)&&nonNegative(counts[kind])))return
  if(!Array.isArray(locations)||locations.length>1000||!Array.isArray(unread)||unread.length>1000||!unread.every(code)||new Set(unread).size!==unread.length||complete!==(unread.length===0))return
  const summed=Object.fromEntries(REFERENCE_KINDS.map(kind=>[kind,0])) as Record<ModelReferenceKind,number>, seen=new Set<string>()
  for(const item of locations){
    if(!object(item)||typeof item.kind!=='string'||!Object.hasOwn(REFERENCE_LABELS,item.kind)||!code(item.location)||!nonNegative(item.count)||item.count===0)return
    const kind=item.kind as ModelReferenceKind,key=JSON.stringify([kind,item.location])
    if(seen.has(key))return
    seen.add(key)
    summed[kind]+=item.count
    if(!Number.isSafeInteger(summed[kind]))return
  }
  const sum=REFERENCE_KINDS.reduce((n,kind)=>n+summed[kind],0)
  if(!Number.isSafeInteger(sum)||sum!==total||REFERENCE_KINDS.some(kind=>summed[kind]!==counts[kind]))return
  // The UI retains only validated fixed-category counts, not paths or internal codes.
  return {total,complete,counts:summed}
}
const CAPABILITIES: Record<string, MessageKey> = { completion: 'Answers', vision: 'Sees pictures', tools: 'Uses tools', thinking: 'Thinks first', embedding: 'Compares texts' }

const useText = () => {
  const { t, locale } = useI18n()
  return { t, locale, size: (bytes: number) => formatBytes(locale, bytes), list: (parts: string[]) => new Intl.ListFormat(locale, { type: 'conjunction' }).format(parts) }
}

function Model({ model, others, uses, busy, canDelete, remove }: { model: LocalModel; others: LocalModel[]; uses: ModelUse[]; busy: boolean; canDelete:boolean; remove: (model: LocalModel) => Promise<boolean> }) {
  const { t, locale, size, list } = useText()
  const api = useApi()
  const [asked, setAsked] = useState(false)
  const [references, setReferences] = useState<VerifiedReferences>()
  const [checking, setChecking] = useState(false), [referenceUnavailable, setReferenceUnavailable] = useState(false)
  const lookupRound = useRef(0)
  // A changed workspace or unmounted inventory must never reuse the previous preflight.
  const settingsUses = uses.join(',')
  useEffect(() => { setAsked(false); setReferences(undefined); setChecking(false); setReferenceUnavailable(false); return () => { ++lookupRound.current } }, [api, canDelete, model.digest, model.sizeBytes, !!model.loaded, settingsUses])
  const checkReferences = async (confirm: boolean) => {
    const round = ++lookupRound.current
    setChecking(true); setReferences(undefined); setReferenceUnavailable(false)
    try {
      const reply = await api.localModelReferences(model.name)
      if (round !== lookupRound.current) return
      const next=verifiedReferences(reply,model.name)
      if (!next) { setReferenceUnavailable(true); return }
      setReferences(next)
      if (confirm && next.complete === true && next.total === 0) setAsked(true)
    } catch {
      if (round === lookupRound.current) setReferenceUnavailable(true)
    } finally {
      if (round === lookupRound.current) setChecking(false)
    }
  }
  const button = useRef<HTMLButtonElement>(null), no = useRef<HTMLButtonElement>(null), was = useRef(false)
  useEffect(() => {
    if (asked) no.current?.focus()
    else if (was.current) button.current?.focus()
    was.current = asked
  }, [asked])
  const here = model.location === 'this-computer'
  const twin = model.digest ? others.find(other => other.digest === model.digest) : undefined
  const facts = [
    model.sizeBytes === null ? t('Size not known') : size(model.sizeBytes), model.family, model.parameterSize, model.quantization,
    model.contextLength !== null && t('Context: {count} tokens', { count: formatNumber(locale, model.contextLength) }),
    model.modifiedAt && t('Changed {date}', { date: formatDate(locale, model.modifiedAt) }),
  ].filter(Boolean)
  return <li className="local-model">
    <div className="local-model-head">
      <strong>{model.name}</strong>
      {here ? <StatusPill>{t('On this computer')}</StatusPill>
        : <StatusPill tone="warning">{t(model.location === 'ollama-cloud' ? 'Ollama Cloud' : model.location === 'other-computer' ? 'On another computer' : 'Place not known')}</StatusPill>}
      {model.loaded && <StatusPill tone="info">{t('Loaded now')}</StatusPill>}
      {here && <button ref={button} type="button" className="btn" disabled={busy || asked || checking || uses.length > 0||!canDelete||!!model.loaded||!model.digest||model.sizeBytes===null} aria-label={t('Delete {item}', { item: model.name })} onClick={() => void checkReferences(true)}>{t('Delete')}</button>}
    </div>
    <p className="muted">{facts.join(' · ')}</p>
    {!!model.capabilities?.length && <p className="muted">{model.capabilities.map(each => Object.hasOwn(CAPABILITIES, each) ? t(CAPABILITIES[each]) : each).join(' · ')}</p>}
    {model.loaded && <p className="muted">{model.loaded.memoryBytes === null ? t('Ollama does not say how much memory it takes.')
      : model.loaded.gpuBytes ? t('Takes {size} of memory, {gpu} of it for the graphics processor.', { size: size(model.loaded.memoryBytes), gpu: size(model.loaded.gpuBytes) })
        : t('Takes {size} of memory.', { size: size(model.loaded.memoryBytes) })}</p>}
    {!!uses.length && <p>{t('Used by your settings: {uses}.', { uses: list(uses.map(use => t(USES[use]))) })}{here && ' ' + t('Choose another model there before you delete it.')}</p>}
    {here && checking && <p role="status">{t('Checking…')}</p>}
    {here && references && references.total > 0 && <p role="status">{t('In use')}: {Object.entries(REFERENCE_LABELS).flatMap(([kind, label]) => {
      const count = references.counts[kind as ModelReferenceKind]
      return count > 0 ? [`${t(label)}: ${formatNumber(locale, count)}`] : []
    }).join(' · ')}</p>}
    {here && (referenceUnavailable || (references && !references.complete)) && <p role="alert">{t('Deleting Ollama models is unavailable until Solum can verify active conversation and Task model use.')}</p>}
    {here && model.loaded && <p>{t('It is loaded now, so something may be using it. Ollama lets go of it some minutes after its last use. Refresh then to delete it.')}</p>}
    {here && !model.digest && <p>{t('Ollama does not say which version of this model it has, so Solum does not delete it.')}</p>}
    {asked && references?.complete === true && references.total === 0 && canDelete && !model.loaded && !!model.digest && model.sizeBytes!==null && !uses.length && <div role="group" className="settings-confirm" aria-label={t('Delete {item}', { item: model.name })}>
      <p>{twin ? t('“{model}” will be deleted from Ollama. “{other}” is the same model under another name, so hardly any space becomes free.', { model: model.name, other: twin.name })
        : model.sizeBytes === null ? t('“{model}” will be deleted from Ollama. How much space that frees is not known.', { model: model.name })
          : t('“{model}” will be deleted from Ollama. That frees up to {size}, or less when other models share files with it.', { model: model.name, size: size(model.sizeBytes) })}
      {!twin && t('Other programs that use Ollama lose it too. To have it again, you have to download it.')}</p>
      <div><button ref={no} type="button" className="btn" disabled={busy} onClick={() => setAsked(false)}>{t('Cancel')}</button>
        <button type="button" className="btn danger" disabled={busy} onClick={() => void remove(model).then(done => { if (!done) { setAsked(false); void checkReferences(false) } })}>{t('Remove for good')}</button></div>
    </div>}
  </li>
}

function Download({ job, busy, act }: { job: ModelDownload; busy: boolean; act: (what: 'go' | 'stop' | 'forget', job: ModelDownload) => void }) {
  const { t, locale, size } = useText()
  const item = useRef<HTMLLIElement>(null), pressed = useRef(false)
  // The button that was pressed goes away with the state that it was for.
  useEffect(() => {
    if (pressed.current && (document.activeElement === document.body || !document.activeElement)) item.current?.focus()
    pressed.current = false
  }, [job.state])
  const press = (what: 'go' | 'stop' | 'forget') => { if(!job.revision||(what==='go'&&!job.address))return;pressed.current = true; act(what, job) }
  const { state, step, totalBytes, doneBytes, freeBytes, model, host } = job
  const rest = totalBytes === null ? null : totalBytes - (doneBytes ?? 0)
  const tooLarge = rest !== null && freeBytes !== null && rest > freeBytes
  const known = totalBytes !== null && totalBytes>0 && doneBytes !== null
  const over = state === 'stopped' || state === 'interrupted' || state === 'failed' || state === 'unclear', some = over && !!doneBytes
  const share = known ? new Intl.NumberFormat(locale, { style: 'percent' }).format(Math.floor(doneBytes / totalBytes * 100) / 100) : ''
  const amount = known ? t('{done} of {total}', { done: size(doneBytes), total: size(totalBytes) }) : ''
  return <li ref={item} tabIndex={-1} className="local-model" aria-label={model}>
    <div className="local-model-head"><strong>{model}</strong><span className="muted">{t('from {host}', { host })}</span></div>
    <p role="status">{state === 'running' ? t(({ looking: 'Asking for it…', downloading: 'Downloading…', checking: 'Checking what has come…' } as const)[step])
      : state === 'asks' ? rest === null ? t('Ollama does not say how large it is. Download it anyway?') : t('It needs at least {size} more. Download it?', { size: size(rest) })
        : t(({ done: 'Downloaded. It is in the list of models.', unclear: 'Ollama says that it is done, but not whether the model is in its list. Refresh, or go on with it.', stopped: 'Solum stopped its pull request; Ollama may keep partial data.', interrupted: 'Solum stopped tracking this download. Recheck Ollama before resuming.', failed: 'The download has failed.' } as const)[state])}</p>
    {state === 'asks' && <p className="muted">{freeBytes === null ? t('How much space is free there is not known, because Solum does not know where Ollama keeps its models.')
      : t(tooLarge ? 'Only {size} are free on the drive for the models. Make room first.' : '{size} are free on the drive for the models.', { size: size(freeBytes) })}</p>}
    {state === 'running' && <div className="local-model-progress">
      <progress aria-label={t('Download of {model}', { model })} {...(known && step === 'downloading' && { value: doneBytes, max: totalBytes, 'aria-valuetext': `${share}, ${amount}` })}/>
      {known && step === 'downloading' && <span className="muted">{share} · {amount}</span>}
    </div>}
    {some && amount && <p className="muted">{amount}</p>}
    {job.error !== undefined && <p role="alert">{errorText(job.error, job.errorText, locale)}</p>}
    {some && <p className="muted">{t('Ollama keeps what has come, so “Go on” usually begins there. When Ollama itself was started anew, it may begin from the start.')}</p>}
    <div className="local-model-actions">
      {/* With keys, so that the focus never stays on a button that means something else now. */}
      {state === 'running' ? <button key="stop" type="button" className="btn" disabled={busy||!job.revision} aria-label={t('Stop the download of {model}', { model })} onClick={() => press('stop')}>{t('Stop')}</button> : <>
        {state === 'asks' && <button key="yes" type="button" className="btn primary" disabled={busy || tooLarge||!job.revision||!job.address} onClick={() => press('go')}>{rest === null ? t('Download') : t('Download {size}', { size: size(rest) })}</button>}
        {over && <button key="go" type="button" className="btn" disabled={busy||!job.revision||!job.address} aria-label={some ? t('Go on with {model}', { model }) : undefined} onClick={() => press('go')}>{t(some ? 'Go on' : 'Try again')}</button>}
        <button key={state === 'asks' ? 'no' : 'forget'} type="button" className="btn" disabled={busy||!job.revision} aria-label={state === 'asks' ? undefined : t('Take {model} off this list', { model })} onClick={() => press(state === 'asks' ? 'stop' : 'forget')}>{t(state === 'asks' ? 'Cancel' : 'Take off this list')}</button>
      </>}
    </div>
  </li>
}

/** The models in Ollama. solumd looks after the downloads, so they go on when this is closed, and are here again when it is opened. */
export function LocalModels({ settings, nameOf, save, changed }: {
  settings: SolumSettings; nameOf: (id: string) => string; save: (patch: SettingsPatch) => Promise<boolean>
  /** Other places show the models, too. */
  changed: () => Promise<void>
}) {
  const api = useApi()
  const { t, size } = useText()
  const [local, setLocal] = useState<Inventory>()
  const [downloads, setDownloads] = useState<ModelDownload[]>([])
  const [lost, setLost] = useState(''), [said, setSaid] = useState('')
  const [text, setText] = useState(''), [allowed, setAllowed] = useState(''),[initialPull,setInitialPull]=useState(false)
  const { busy, error, run } = useAction()
  const heading = useRef<HTMLHeadingElement>(null)
  const running = downloads.some(({ state }) => state === 'running')
  const done = downloads.filter(({ state }) => state === 'done').map(({ id }) => id).join(' ')
  const live = useRef(true), asked = useRef(0)
  /** Counts up with each change of what is wanted, so that nothing begins that was wanted before. */
  const wanted = useRef(0)
  const allowPull = (yes: boolean) => { wanted.current++; setInitialPull(yes) }
  const allowHost = (host: string) => { wanted.current++; setAllowed(host) }
  const want = (model: string) => { wanted.current++; setText(model); setAllowed(''); setInitialPull(false); setSaid('') }

  // What was asked for last counts, not what comes last.
  const load = async () => {
    const round = ++asked.current
    try {
      const next = await api.localModels()
      if (live.current && round === asked.current) { setLost(''); setLocal(next.local); setDownloads(next.downloads); allowPull(false); allowHost('') }
    } catch (failure) {
      if (live.current && round === asked.current) {setLost(errorMessage(failure));setLocal(previous=>previous?{...previous,generation:undefined,deletionAvailable:false}:previous); allowPull(false); allowHost('')}
    }
  }
  const first = useRef(true)
  useEffect(() => { live.current = true; return () => { live.current = false; wanted.current++ } }, [])
  useEffect(() => {
    void load()
    // One has ended since this was opened. What was there before is known everywhere.
    if (!first.current && done) void changed()
    first.current = false
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [api, done])
  useEffect(() => {
    let over = false
    let wait: ReturnType<typeof setTimeout>
    const look = () => void api.modelDownloads().then(next => { if (!over) { setLost(''); setDownloads(next) } }, failure => { if (!over) setLost(errorMessage(failure)) })
      .finally(() => { if (!over) wait = setTimeout(look, running ? RUNNING_MS : IDLE_MS) })
    wait = setTimeout(look, running ? RUNNING_MS : IDLE_MS)
    return () => { over = true; clearTimeout(wait) }
  }, [api, running])

  const put = (job: ModelDownload) => setDownloads(now => now.some(({ id }) => id === job.id) ? now.map(each => each.id === job.id ? job : each) : [job, ...now.filter(({ model }) => !sameModel(model, job.model))])
  const name = parseModelName(text), parsed = typeof name === 'object' ? name : undefined
  // What was shown counts for two minutes, and reading can take longer. So it is looked at again, and the yes stays as long as it is the same Ollama.
  const begin = (model: string, host?: string) => {
    const endpoint = local?.endpoint
    if (!endpoint || !local?.generation || !initialPull || lost || busy) return
    void run('get', async () => {
      setSaid('')
      const mine = ++wanted.current, round = ++asked.current
      const now = (await api.localModels()).local
      // Another name, a yes taken back or a closed panel ends it here. What was typed meanwhile stays.
      if (!live.current) return
      if (round === asked.current) setLocal(now)
      if (mine !== wanted.current) return
      if (now.endpoint !== endpoint || !now.generation) { allowPull(false); allowHost(''); setSaid(t('Ollama has changed meanwhile, so nothing was started. Allow it again if you still want it.')); return }
      put(await api.getModel(model, host, { endpoint, generation: now.generation, allowInitialPull: true }))
      if (mine === wanted.current) want('')
    })
  }
  const act = (what: 'go' | 'stop' | 'forget', job: ModelDownload) => void run(what, async () => {
    if(!job.revision)return;
    if (what === 'go') put(await api.goOnWithModel(job.id, job.state === 'asks' ? job.totalBytes : undefined,job.revision))
    else if (what === 'stop') put(await api.stopModel(job.id,job.revision))
    else { setDownloads(await api.forgetModel(job.id,job.revision)); heading.current?.focus() }
  })
  const remove = (model: LocalModel) => run('remove', async () => {
    setSaid('')
    if(!local?.endpoint||!local.generation||!local.deletionAvailable||!local.loadedKnown||lost||model.loaded)return;
    const next = await api.removeModel(model,{endpoint:local.endpoint,generation:local.generation})
    ++asked.current
    setLocal(next)
    setSaid(t('“{model}” was deleted.', { model: model.name }))
    heading.current?.focus()
    void changed()
  })

  const models = local?.models ?? [], here = models.filter(({ location }) => location === 'this-computer')
  const can = (what: string) => here.filter(({ capabilities }) => !capabilities || capabilities.includes(what))
  const { embeddingModel } = settings.memory, answers = settings.models.taskOverrides.local_private
  const embedding = models.find(model => sameModel(model.name, embeddingModel)), missing = local?.state === 'ready' && !!embeddingModel && !embedding
  const answerIds = can('completion').map(model => 'ollama/' + model.name), embeddings = can('embedding').map(model => model.name)
  const ready = local?.state === 'ready' && !local.elsewhere
  const available=!!(ready&&local?.endpoint&&local.generation&&!lost)
  const known = parsed && models.find(model => sameModel(model.name, parsed.name))

  return <section className="settings-group"><h3 ref={heading} id="local-models" tabIndex={-1}>{t('Local models in Ollama')}</h3><div className="settings-group-body">
    <div className="settings-list">
      <div className="local-model-head">
        <p role="status">{!local ? lost ? '' : t('Loading…') : local.state === 'ready' ? local.elsewhere ? t('Ollama answers at {address}, which is another computer. Get and delete its models there.', { address: local.address })
          : local.version ? t('Ollama {version} is running on this computer.', { version: local.version }) : t('Ollama is running on this computer. It does not say which version it is.')
          : local.state === 'missing' ? t('Ollama was not found on this computer. Install it from ollama.com and open it, then refresh. Solum does not install it.')
            : local.state === 'stopped' ? local.elsewhere ? t('Nobody answers at {address}, where Solum looks for Ollama.', { address: local.address }) : t('Ollama is installed but not running. Open it, then refresh. Solum does not start it.')
              : t('Something answers at {address}, but not as Ollama does. It may be another program or a version that Solum does not know.', { address: local.address })}</p>
        <button type="button" className="btn" disabled={!!busy} onClick={() => void run('look', load)}><RefreshCw/>{t('Refresh')}</button>
      </div>
      {local?.state === 'ready' && !local.commandFound && <p className="muted">{t('Solum did not find the ollama command, so it does not offer these models in the chat yet.')}</p>}
      {local?.state === 'ready' && !local.loadedKnown && <p className="muted">{t('This version of Ollama does not say which models are loaded, so Solum deletes none. A newer one says it.')}</p>}
      {(lost || error) && <p role="alert">{lost || error}</p>}
    </div>
    {local?.state === 'ready' && <>
      <div className="settings-row"><div className="settings-label"><label htmlFor="local-answers">{t('Answers that stay on this computer')}</label><p>{t('What Auto asks first when a message may not leave this computer. This is “Local & Private” below.')}</p></div>
        <div className="settings-control"><select id="local-answers" value={answers} onChange={event => void save({ models: { taskOverrides: { ...settings.models.taskOverrides, local_private: event.target.value } } } as SettingsPatch)}>
          <option value="">{t('Use default')}</option>{[...new Set([...(answers ? [answers] : []), ...answerIds])].map(id => <option key={id} value={id}>{id.startsWith('ollama/') ? id.slice(7) : nameOf(id)}</option>)}</select></div></div>
      {settings.memory.openaiEmbedding ? <p className="muted">{t('Search by meaning now uses OpenAI. Choose Off or a model on this computer under Settings → Memory.')}</p>
        : <div className="settings-row"><div className="settings-label"><label htmlFor="local-embedding">{t('Search by meaning')}</label><p>{t('Compares your pages in memory with what you look for. Only a model on this computer gets them.')}</p>
        {missing && <p role="alert">{t('“{model}” is chosen but not downloaded, so nothing is found by meaning.', { model: embeddingModel })}</p>}
        {embedding && embedding.location !== 'this-computer' && <p role="alert">{t('“{model}” does not run on this computer, so Solum does not use it.', { model: embeddingModel })}</p>}</div>
        <div className="settings-control"><select id="local-embedding" value={embedding?.name ?? embeddingModel} onChange={event => void save({ memory: { embeddingModel: event.target.value } })}>
          <option value="">{t('Off')}</option>{[...new Set([...(embeddingModel ? [embedding?.name ?? embeddingModel] : []), ...embeddings])].map(each => <option key={each} value={each}>{each}</option>)}</select></div></div>}
      {ready&&!local.deletionAvailable&&<p className="muted">{t('Deleting Ollama models is unavailable until Solum can verify active conversation and Task model use.')}</p>}
      {models.length ? <ul className="local-models" aria-label={t('Models in Ollama')}>{models.map(model => <Model key={model.name+':'+(local.generation??'unknown')} canDelete={available&&!!local.deletionAvailable&&local.loadedKnown} model={model} others={here.filter(other => other !== model)} uses={usesOfModel(settings, model.name)} busy={!!busy} remove={remove}/>)}</ul>
        : <p className="settings-list muted">{t('No model is downloaded yet.')}</p>}
    </>}
    {!!downloads.length && <ul className="local-models" aria-label={t('Downloads of models')}>{downloads.map(job => <Download key={job.id} job={job} busy={!!busy} act={act}/>)}</ul>}
    {ready && <form className="settings-list" onSubmit={event => { event.preventDefault(); if (available&&initialPull&&parsed && (!parsed.otherHost || allowed === parsed.host)) begin(parsed.name, parsed.otherHost ? allowed : undefined) }}>
      <h4><label htmlFor="local-model-name">{t('Get a model')}</label></h4>
      <div className="settings-list-add"><input id="local-model-name" className="field" value={text} maxLength={400} spellCheck={false} autoCapitalize="off" autoComplete="off" placeholder={EXAMPLE} aria-describedby="local-model-about" onChange={event => want(event.target.value)}/>
        <button className="btn" disabled={!!busy || !available||!initialPull||!parsed || (parsed.otherHost && allowed !== parsed.host)}>{t('Look for it')}</button></div>
      <div id="local-model-about">
        {text.trim() && !parsed ? <p>{t(name === 'address' ? 'Give only the name of the model, such as gemma3:4b, and no web address.' : name === 'host' ? 'The first part of this name would be another server, and it is not the public name of one. Solum gets nothing from there.' : 'This is not a name that Ollama knows, such as gemma3:4b.')}</p>
          : <p className="muted">{t('Ollama downloads from {host} on the internet. That server sees your internet address and requested model, not your workspace. Ollama reports sizes only after a pull begins; Solum asks for further approval when sizes are reported.', { host: parsed?.host ?? OLLAMA_REGISTRY })}</p>}
        {known && <p className="muted">{t('“{model}” is here already. Ollama looks for a newer version of it.', { model: known.name })}</p>}
        {parsed?.cloud && <p>{t('By its name, this model runs on Ollama’s servers. What you ask it would leave this computer.')}</p>}
      </div>
      {parsed&&<label className="flex gap-2 items-center"><input type="checkbox" checked={initialPull} onChange={event=>allowPull(event.target.checked)}/><span>{t('A size check can start downloading before Ollama reports the size. Allow this initial pull first.')}</span></label>}
      {parsed&&<p className="muted">{t('The reported download size may grow. Solum cannot enforce a hard byte cap before Ollama reports each layer.')}</p>}
      {parsed?.otherHost && <div className="settings-confirm"><p>{t('This name leads to another server: {host}. It is not Ollama’s own library, and Ollama does not check what is there. Use it only when you know who runs it.', { host: parsed.host })}</p>
        <label className="flex gap-2 items-center"><input type="checkbox" checked={allowed === parsed.host} onChange={event => allowHost(event.target.checked ? parsed.host : '')}/><span>{t('Allow {host} for this model', { host: parsed.host })}</span></label></div>}
      {!text && (missing || !embeddings.length) && (() => {
        const other = parseModelName(missing ? embeddingModel : SUGGESTED_EMBEDDING)
        if (typeof other === 'string' || downloads.some(job => sameModel(job.model, other.name))) return null
        return <p className="local-model-head"><span className="muted">{t('For the search by meaning:')}</span><button type="button" className="btn" disabled={!!busy} onClick={() => want(other.name)}>{t('Look for {model}', { model: missing ? embeddingModel : SUGGESTED_EMBEDDING })}</button></p>
      })()}
    </form>}
    <p role="status" className={said ? 'settings-list' : undefined}>{said}</p>
  </div>
    {ready && <p className="settings-hint">{[
      local.listedBytes === null ? t('The size of all models together is not known.') : t('The models on this computer have {size} together, as Ollama lists them. Models can share files, so the disk may hold less.', { size: size(local.listedBytes) }),
      local.freeBytes === null ? t('How much space is free there is not known, because Solum does not know where Ollama keeps its models.') : t('{size} are free on the drive for the models.', { size: size(local.freeBytes) }),
    ].join(' ')}</p>}
  </section>
}
