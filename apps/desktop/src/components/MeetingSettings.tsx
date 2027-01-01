import { appleConnectionClient } from '../appleConnections'
import { DevicePermissionLink } from './DevicePermissions'
import { onWindowFocus } from '../windowFocus'
import { useEffect, useRef, useState } from 'react'
import { CALL_APPS } from '../../../../packages/core/src/meetings/callApps'
import type { MeetingWatchStatus } from '../../../../packages/core/src/meetings/meetingWatch'
import { SCREEN_SETTINGS } from '../devicePermissions'
import { useI18n } from '../i18n'
import { useApi } from '../workspace'
import { SCREEN_HOW } from './ScreenRecording'
import { Row } from './settingsParts'
import { StatusPill, useAction, type ViewProps } from './ui'

/** Being told of calls, recordings that begin by themselves, and the sound of the others. Each is a yes of its own, and what it means stands beside it. */
export function MeetingSettings({ refresh }: { refresh?: ViewProps['refresh'] }) {
  const { t } = useI18n(), api = useApi(), [status, setStatus] = useState<MeetingWatchStatus>(), { busy, error, run } = useAction(refresh)
  const asked = useRef(0)
  const take = async (look: Promise<MeetingWatchStatus>) => { const mine = ++asked.current, next = await look; if (mine === asked.current) setStatus(next); return next }
  useEffect(() => {
    void take(api.meetingWatch()).then(({ supported, others }) => { if (supported && others) return take(api.meetingPermission(false)) }).catch(() => undefined)
    // The user may have been in the System Settings.
    const back = () => { void take(api.meetingWatch()).then(({ others }) => { if (others) return take(api.meetingPermission(false)) }).catch(() => undefined) }
    const stopFocus = onWindowFocus(back)
    return () => { asked.current++; stopFocus() }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [api])
  if (!status) return null
  if (!status.supported) return <Row label={t('Notice calls')} hint={t('Only the Mac app can notice calls.')}><span className="muted">{t('Not on this computer')}</span></Row>
  const { notice, own, others, permission, problem } = status
  const change = (what: Parameters<typeof api.changeMeetings>[0]) => void run('change', async () => {
    const next = await take(api.changeMeetings(what))
    if (!appleConnectionClient.here() && 'others' in what && what.others && next.permission !== 'allowed') await take(api.meetingPermission(true))
  })
  const toggle = (label: string, on: boolean, turn: () => void, id: string) => <button id={id} type="button" role="switch" className="mac-switch" aria-label={label} aria-checked={on} disabled={!!busy} onClick={turn}><span/></button>
  return <>
    <Row label={t('Notice calls')} id="meeting-notice" hint={[problem && t(problem === 'system' ? 'This version of macOS cannot tell who uses the microphone. It needs 14.2 or later.' : 'The part of the app that looks for calls does not answer. Solum tries it again by itself.'),
      t('Every few seconds, Solum looks whether a call app or a browser that it knows uses the microphone, and then asks whether to record. That is a guess: a sound check looks the same. It hears nothing for this. Safari is not among them.')].filter(Boolean).join(' ')}>
      {toggle(t('Notice calls'), notice, () => change({ notice: !notice }), 'meeting-notice')}
    </Row>
    {notice && <Row label={t('Record without asking')} hint={t('For the apps that you choose here, a recording begins by itself when a call has probably begun, and ends when it is probably over or the screen is locked. The bar at the top and the menu bar show it, and you can stop it at any time. Tell the others that you record.')}>
      <div className="flex flex-wrap justify-end gap-1" role="group" aria-label={t('Record without asking')}>{CALL_APPS.filter(({ browser }) => !browser).map(({ id, name }) =>
        <button key={id} type="button" className="chip" aria-pressed={own.includes(id)} disabled={!!busy} onClick={() => change({ app: id, own: !own.includes(id) })}>{name}</button>)}</div>
    </Row>}
    <Row label={t('Record the sound of the others')} id="meeting-others" hint={t('A meeting that you record then has the sound of the call app beside your microphone, and of no other app. No picture is taken. In a browser that is the sound of all its tabs. If no call app that Solum knows uses the microphone, only the microphone is recorded.')}>
      {toggle(t('Record the sound of the others'), others, () => change({ others: !others }), 'meeting-others')}
    </Row>
    {others && <Row label={t('Permission of macOS')} hint={permission === 'missing' ? t(SCREEN_HOW) : t('macOS has one permission for the screen and the sound of other apps.')}>
      <StatusPill tone={permission === 'allowed' ? 'success' : permission === 'missing' ? 'warning' : 'neutral'}>{t(({ allowed: 'Allowed', missing: 'Not allowed', unknown: 'Unknown' } as const)[permission])}</StatusPill>
      {appleConnectionClient.here() ? <DevicePermissionLink/> : permission !== 'allowed' && <><button type="button" className="btn" disabled={!!busy} onClick={() => void run('ask', () => take(api.meetingPermission(true)))}>{t('Ask macOS')}</button><a className="btn" href={SCREEN_SETTINGS}>{t('Open System Settings')}</a></>}
    </Row>}
    {error && <p role="alert" className="settings-hint">{error}</p>}
  </>
}
