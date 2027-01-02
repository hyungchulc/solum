import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import type { InstallBlocker } from '../../../../packages/core/src/updates/updateCheck'
import { appUpdate, newsIn, nobodyHere, PLACES, type InstallStep, type UpdateState } from '../appUpdate'
import type { SolumSettings } from '../api'
import { useI18n, type MessageKey } from '../i18n'
import { errorText } from '../i18n/said'
import { useApi } from '../workspace'
import { Markdown } from './Markdown'
import { Group, Row } from './settingsParts'
import { formatBytes } from './StoragePanel'
import { Disclosure, errorMessage, stamp } from './ui'

const WAITS: Record<InstallBlocker, MessageKey> = {
  recording: 'the microphone, which is in use', job: 'a job, an import or an export', task: 'a Task that is at work', answer: 'an answer that is being written',
  backup: 'a backup or a restore', incognito: 'the end of incognito',
}
const STEPS: Record<InstallStep, MessageKey> = {
  checking: 'Checking the update and making a backup…', unpacking: 'Getting the new version ready…', closing: 'Solum closes now and opens again…',
}
const useUpdate = () => useSyncExternalStore(appUpdate.watch, appUpdate.get)
/** While something moves, it is looked at again and again. Otherwise solumd only says what it knows. */
const BUSY_MS = 700, LOOK_MS = 60_000

/** What an install is at, with the way out of it as long as there is one. */
function InstallProgress({ at }: { at: NonNullable<UpdateState['at']> }) {
  const { t, locale } = useI18n()
  const waits = typeof at === 'object' ? new Intl.ListFormat(locale, { type: 'conjunction' }).format(at.waits.map(each => t(WAITS[each]))) : ''
  return <>
    <span role="status">{typeof at === 'object' ? t('Waiting for: {what}. Then it goes on by itself.', { what: waits }) : t(STEPS[at])}</span>
    {typeof at === 'object' && <button type="button" className="btn" onClick={appUpdate.cancel}>{t('Cancel')}</button>}
  </>
}
const problemText = (problem: NonNullable<UpdateState['problem']>, t: (key: MessageKey) => string) => typeof problem === 'string' ? t(problem) : errorMessage(problem)

/** In Settings → About Solum. The three switches come from there, because every setting is saved in the same way. */
export function UpdateSettings({ looks, installs, channel, openBackups }: { looks: ReactNode; installs: ReactNode; channel: ReactNode; openBackups: () => void }) {
  const { t, locale } = useI18n(), api = useApi()
  const { view, place, at, needsBackupFolder, problem } = useUpdate()
  const [sure, setSure] = useState(false)
  const moving = view?.phase === 'downloading' || view?.phase === 'checking'
  useEffect(() => { void appUpdate.look(api).catch(() => {}); void appUpdate.lookAtPlace() }, [api])
  useEffect(() => {
    if (!moving) return
    const timer = setInterval(() => void appUpdate.look(api).catch(() => {}), BUSY_MS)
    return () => clearInterval(timer)
  }, [api, moving])
  if (!view) return null
  const { found, checkedAt, phase } = view, { before, reason, step } = place ?? {}, busy = !!at || moving
  const state = !view.offered ? t('This build of Solum has no updates yet, because no place for them is set in it.')
    : phase === 'checking' ? t('Asking for the newest version…') : !checkedAt ? t('Solum has not looked for a newer version yet.')
      : [!found && t('This is the newest version.'), t('Last checked {time}.', { time: stamp(checkedAt, locale) })].filter(Boolean).join(' ')
  const failure = problem ? problemText(problem, t) : view.problem && errorText(view.problem.error, view.problem.errorText)
  return <Group title={t('Updates')}>
    <Row label={t('Version {version}', { version: view.version })} hint={state}>
      {view.offered && <button id="check-for-updates" type="button" className="btn" disabled={busy} onClick={() => void appUpdate.check(api)}>{t('Check for updates')}</button>}
    </Row>
    {found && <Row label={t('Solum {version} is available', { version: found.version })} hint={found.wentBack ? t('You went back from this version, so Solum does not install it by itself.') : undefined}>
      {!place ? null : reason ? <>{!found.page && <span className="muted">{t(PLACES[reason])}</span>}{found.page && <a className="btn" href={found.page} target="_blank" rel="noreferrer">{t('Open the page')}</a>}</>
        : at ? <InstallProgress at={at}/>
          : found.bytes === undefined ? <span className="muted">{t('It has no file for this computer.')}</span>
            : phase === 'downloading' ? <>
              <span className="muted tabular-nums"><progress max={found.bytes} value={view.doneBytes ?? 0} aria-label={t('Download of the update')}/> {t('{done} of {total}', { done: formatBytes(locale, view.doneBytes ?? 0), total: formatBytes(locale, found.bytes) })}</span>
              <button type="button" className="btn" onClick={() => void appUpdate.stopDownload(api)}>{t('Stop')}</button>
            </>
              : phase === 'ready' ? <button type="button" className="btn primary" onClick={() => void appUpdate.install(api, { version: found.version })}>{t('Install and restart')}</button>
                : <button type="button" className="btn primary" disabled={busy} onClick={() => void appUpdate.download(api, found.version)}>{t('Download ({size})', { size: formatBytes(locale, found.bytes) })}</button>}
    </Row>}
    {found && <div className="px-4 pb-3">
      <Disclosure title={t('What is new in {version}', { version: found.version })}><Markdown text={newsIn(found, locale)}/></Disclosure>
      {phase === 'ready' && !at && place && !reason && <p className="muted">{t('It is downloaded and checked. Solum makes a backup, closes, and opens again as the new version. Your workspace stays.')}</p>}
    </div>}
    {needsBackupFolder && found && <div className="px-4 pb-3" role="alert">
      <p>{t('Solum makes a backup before an update, and no folder for backups is chosen yet.')}</p>
      <div className="actions"><button type="button" className="btn primary" onClick={openBackups}>{t('Choose a folder in Advanced')}</button>
        <button type="button" className="btn" onClick={() => void appUpdate.install(api, { version: found.version, withoutBackup: true })}>{t('Install without a backup')}</button></div>
    </div>}
    {failure && <p className="muted px-4 pb-3" role="alert">{failure}</p>}
    {step === 'failed' && !failure && <p className="muted px-4 pb-3">{t('The last update could not be put in place. Solum is as it was.')}</p>}
    {view.offered && <>{looks}{place && !reason && installs}{channel}</>}
    {before && <Row label={t('Version {version} is kept', { version: before.version })} hint={before.tooOld ? tooOld(before, t) : sure ? t('Solum closes and opens again as {version}. Your workspace stays as it is now.', { version: before.version }) : t('It is the one from before the last update.')}>
      {!before.tooOld && (sure ? <><button type="button" className="btn primary" disabled={busy} onClick={() => { setSure(false); void appUpdate.goBack(api) }}>{t('Go back to it')}</button><button type="button" className="btn" onClick={() => setSure(false)}>{t('Cancel')}</button></>
        : <button type="button" className="btn" disabled={busy} onClick={() => setSure(true)}>{t('Go back to {version}', { version: before.version })}</button>)}
    </Row>}
  </Group>
}
type T = (key: MessageKey, params?: Record<string, string>) => string
const tooOld = ({ version, backup }: { version: string; backup?: string }, t: T) => backup
  ? t('Version {version} cannot read your workspace any more, because the update has changed its form. The backup from right before it is {backup}.', { version, backup })
  : t('Version {version} cannot read your workspace any more, because the update has changed its form.', { version })

/**
 * Above the page: that there is a newer version, once the user lets Solum look by itself, and what is new after an update. It also does
 * what the user has switched on: it gets a new version, and puts it in place while nobody is at the window.
 */
export function UpdateNotice({ general, openSettings }: { general: Pick<SolumSettings['general'], 'updateCheck' | 'updateInstall'>; openSettings: () => void }) {
  const { t, locale } = useI18n(), api = useApi()
  const { view, place, at, problem, needsBackupFolder } = useUpdate()
  const [closed, setClosed] = useState('')
  const used = useRef(Date.now()), { updateCheck, updateInstall } = general, byItself = updateCheck && updateInstall
  const found = view?.found, phase = view?.phase
  useEffect(() => {
    const note = () => { used.current = Date.now() }, events = ['pointerdown', 'keydown', 'focus'] as const
    for (const event of events) window.addEventListener(event, note, true)
    return () => { for (const event of events) window.removeEventListener(event, note, true) }
  }, [])
  useEffect(() => {
    const look = () => void appUpdate.look(api).catch(() => {})
    look()
    if (!updateCheck) return
    const timer = setInterval(look, LOOK_MS)
    return () => clearInterval(timer)
  }, [api, updateCheck])
  // The menus of the app and of its icon.
  useEffect(() => {
    const asked = () => { openSettings(); if (appUpdate.get().view?.offered) void appUpdate.check(api) }
    window.addEventListener('solum:check-updates', asked)
    return () => window.removeEventListener('solum:check-updates', asked)
  }, [api, openSettings])
  useEffect(() => { if (byItself && found && !place) void appUpdate.lookAtPlace() }, [byItself, found, place])
  const version = found?.version, mayInstall = byItself && !!place && !place.reason && found?.bytes !== undefined && !found.wentBack && !at && !problem && !view?.problem && !needsBackupFolder
  useEffect(() => {
    if (!mayInstall || version === undefined) return
    if (phase === 'idle') return void appUpdate.download(api, version)
    if (phase !== 'ready') return
    const timer = setInterval(() => { if (nobodyHere(used.current)) void appUpdate.install(api, { version, quiet: true }) }, LOOK_MS)
    return () => clearInterval(timer)
  }, [api, mayInstall, phase, version])
  const news = view?.news
  return <>
    {news && <div className="refresh-notice" role="status"><div className="flex-1 min-w-0"><span>{t('Solum was updated to {version}.', { version: news.version })}</span>
      <Disclosure title={t('What is new in {version}', { version: news.version })}><Markdown text={newsIn(news, locale)}/></Disclosure></div>
      <button type="button" className="btn" onClick={() => void appUpdate.seen(api)}>{t('Close')}</button></div>}
    {at ? <div className="refresh-notice"><InstallProgress at={at}/></div>
      : updateCheck && found && !found.wentBack && closed !== found.version && <div className="refresh-notice" role="status"><span>{t('Solum {version} is available', { version: found.version })}</span>
        <button type="button" className="btn" onClick={openSettings}>{t('Show')}</button><button type="button" className="btn" onClick={() => setClosed(found.version)}>{t('Close')}</button></div>}
  </>
}

/** On the screen that says that solumd did not start: the way back, when that began with an update. */
export function UpdateWayBack() {
  const { t } = useI18n(), { place, at, problem } = useUpdate()
  useEffect(() => { void appUpdate.lookAtPlace() }, [])
  const before = place?.before
  if (!before || !place) return null
  return <>
    <p className="muted">{before.tooOld ? tooOld(before, t) : t('Solum was updated to {version} before. You can go back to {before}, which is still here. Your workspace stays as it is.', { version: place.to ?? '', before: before.version })}</p>
    {problem && <p className="muted" role="alert">{problemText(problem, t)}</p>}
    {!before.tooOld && <button type="button" className="btn" disabled={!!at} onClick={() => void appUpdate.goBack()}>{t('Go back to {version}', { version: before.version })}</button>}
  </>
}
