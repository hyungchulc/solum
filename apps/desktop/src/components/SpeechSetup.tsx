import { useEffect, useRef, useState } from 'react'
import { WHISPER_PAGE, type SpeechSetup as Setup } from '../../../../packages/core/src/models/speechModels'
import { useI18n, type MessageKey } from '../i18n'
import { errorText } from '../i18n/said'
import { useApi } from '../workspace'
import { formatBytes } from './StoragePanel'
import { errorMessage, StatusPill, useAction } from './ui'

const LOOK_MS = 1000
const PRODUCT = 'whisper.cpp', SITE = 'huggingface.co'
/** The first one is the more exact one. */
const KINDS: Record<string, MessageKey> = { 'large-v3-turbo-q5_0': 'Understands more, and takes longer.', 'small-q5_1': 'For a slow computer. It mishears more.' }
const REFUSED = [
  'Solum does not start this program, because others can change it here: {place}. Put it where only you can write, such as in this folder: {folder}.',
  'Solum does not start this program, because it cannot tell who can change files here: {place}. Put it into this folder: {folder}.',
] as const satisfies readonly MessageKey[]
const FOUND = {
  used: 'Solum uses this {product}:',
  found: 'There is a program with the name of {product} here. Solum has not started it:',
  missing: 'Get {product} from its makers and unpack it into this folder: {folder}. Solum also finds it where programs usually are.',
  unusable: 'There is a program with the name of {product}, but it does not start or is too old. Get a newer one and unpack it into this folder: {folder}.',
} as const satisfies Partial<Record<Setup['program'], MessageKey>>

/**
 * What this computer still needs to turn a recording into text by itself. Shows nothing where the system does it. A program that is here is
 * started only after a press beside its whole path, and Solum gets only the model, after a press on the button that names its size. `ready` comes once when both are there.
 */
export function SpeechSetup({ ready, all }: { ready: () => unknown; /** Also when nothing is missing, with a way to delete a model. */ all?: boolean }) {
  const { t, locale } = useI18n(), api = useApi()
  const [setup, setSetup] = useState<Setup | null>(null)
  const [asked, setAsked] = useState(''), [lost, setLost] = useState('')
  const { busy, error, run } = useAction()
  const live = useRef(true), was = useRef<boolean>(undefined), said = useRef(ready)
  said.current = ready
  const take = (next: Setup | null) => {
    if (!live.current) return
    setLost(''); setSetup(next)
    if (!next) return
    if (was.current !== undefined && was.current !== next.ready) void said.current()
    was.current = next.ready
  }
  const look = () => api.speechSetup().then(take, failure => { if (live.current) setLost(errorMessage(failure)) })
  useEffect(() => { live.current = true; was.current = undefined; setSetup(null); void look(); return () => { live.current = false } }, [api])
  const running = setup?.download?.state === 'running'
  useEffect(() => {
    if (!running) return
    let over = false, wait: ReturnType<typeof setTimeout>
    const next = () => void look().finally(() => { if (!over) wait = setTimeout(next, LOOK_MS) })
    wait = setTimeout(next, LOOK_MS)
    return () => { over = true; clearTimeout(wait) }
  }, [api, running])

  if (!setup || setup.ready && !all) return null
  const size = (bytes: number) => formatBytes(locale, bytes), { program, path, digest, folder, models, download, freeBytes } = setup, here = program === 'used' || program === 'found'
  const some = models.some(({ there }) => there)
  return <section className="space-y-2" aria-label={t('Text from speech on this computer')}>
    {!setup.ready && <p>{t('{product} is a free program that turns a recording into text on this computer. It needs a model for that. The recording is sent nowhere.', { product: PRODUCT })}</p>}
    <div className="flex flex-wrap items-center gap-2">
      <p className="break-words" role={program === 'unusable' || program === 'refused' ? 'alert' : undefined}>{program === 'refused' ? t(REFUSED[setup.unsure ? 1 : 0], { place: setup.open ?? '', folder }) : t(FOUND[program], { product: PRODUCT, folder })}</p>
      {!here && <><a className="btn" href={WHISPER_PAGE} target="_blank" rel="noreferrer">{t('Get {product}', { product: PRODUCT })}</a>
        <button type="button" className="btn" disabled={!!busy} onClick={() => void run('look', async () => take(await api.speechSetup()))}>{t('Check again')}</button></>}
    </div>
    {path !== undefined && <p className="break-all"><code>{path}</code></p>}
    {program === 'found' && path !== undefined && digest !== undefined && <>
      {setup.changed && <p role="alert">{t('This is another file than the one that you said yes to.')}</p>}
      <p className="muted">{t('It runs with all your rights and gets the recordings that become text. Your yes is only for this file at this place.')}</p>
      <button type="button" className="btn" disabled={!!busy} onClick={() => void run('use', async () => take(await api.useSpeechProgram(path, digest)))}>{t('Use this program')}</button></>}
    {program === 'used' && all && <button type="button" className="btn" disabled={!!busy} onClick={() => void run('forget', async () => take(await api.forgetSpeechProgram()))}>{t('Stop using this program')}</button>}
    <ul className="local-models">{models.map(model => {
      const job = download?.model === model.id ? download : undefined, rest = model.bytes - model.partBytes, going = job?.state === 'running', part = !going && model.partBytes > 0
      return <li key={model.id} className="local-model" aria-label={model.name}>
        <div className="local-model-head"><strong>{model.name}</strong>{model.there && <StatusPill>{t('On this computer')}</StatusPill>}
          {all && (model.there || part) && asked !== model.id && <button type="button" className="btn" disabled={!!busy || running} aria-label={t('Delete {item}', { item: model.name })} onClick={() => setAsked(model.id)}>{t('Delete')}</button>}</div>
        <p className="muted">{size(model.bytes)}{Object.hasOwn(KINDS, model.id) && ` · ${t(KINDS[model.id])}`}</p>
        {going && <div className="local-model-progress" role="status">
          <span>{t(job.step === 'checking' ? 'Checking what has come…' : 'Downloading…')}</span>
          <progress aria-label={t('Download of {model}', { model: model.name })} {...(job.step === 'downloading' && { value: job.doneBytes, max: job.totalBytes })}/>
          <span className="muted">{t('{done} of {total}', { done: size(job.doneBytes), total: size(job.totalBytes) })}</span>
        </div>}
        {job?.error !== undefined && <p role="alert">{errorText(job.error, job.errorText, locale)}</p>}
        {part && <p className="muted">{t('{done} of {total}', { done: size(model.partBytes), total: size(model.bytes) })}</p>}
        {going ? <div className="local-model-actions"><button type="button" className="btn" disabled={!!busy} aria-label={t('Stop the download of {model}', { model: model.name })} onClick={() => void run('stop', async () => take(await api.stopSpeechModel()))}>{t('Stop')}</button></div>
          : !model.there && (all || !some) && <div className="local-model-actions"><button type="button" className="btn" disabled={!!busy || running} aria-label={`${model.name}: ${t('Download {size}', { size: size(rest) })}`}
            onClick={() => void run('get', async () => take(await api.getSpeechModel(model.id, model.bytes)))}>{t('Download {size}', { size: size(rest) })}</button></div>}
        {asked === model.id && <div className="settings-confirm" role="group" aria-label={t('Delete {item}', { item: model.name })}><p>{t('To have it again, you have to download it.')}</p>
          <div><button type="button" className="btn" autoFocus disabled={!!busy} onClick={() => setAsked('')}>{t('Cancel')}</button>
            <button type="button" className="btn danger" disabled={!!busy} onClick={() => void run('remove', async () => take(await api.removeSpeechModel(model.id))).then(() => setAsked(''))}>{t('Remove for good')}</button></div></div>}
      </li>
    })}</ul>
    {(all || !some) && <p className="muted">{t('A model comes from {host}. That site sees your internet address, and nothing of Solum.', { host: SITE })}{freeBytes !== null && ` ${t('{size} are free on the drive for the models.', { size: size(freeBytes) })}`}</p>}
    {(error || lost) && <p role="alert">{error || lost}</p>}
  </section>
}
