import { useEffect, useState } from 'react'
import type { Bootstrap, SettingsSection, SolumSettings } from '../api'
import { useApi } from '../workspace'
import { formatNumber, useI18n, type MessageKey } from '../i18n'
import { sourceNames } from '../recordSources'
import type { RecordMaker } from '../../../../packages/core/src/db/recordViews'
import { Group, Row } from './settingsParts'
import { RecordingState } from './ScreenRecording'
import { StatusPill } from './ui'
import { useComputer } from '../computer'

/**
 * Everything that makes records without a press of the user for each of them, with how it stands now and the way to its own switch.
 * There is no second switch here, so nothing can say something else than the feature does.
 */
export function RecordSources({ data, settings, goTo, openConnections }: { data: Bootstrap; settings: SolumSettings; goTo: (tab: SettingsSection, field: string) => void; openConnections?: () => void }) {
  const api = useApi(), { t, locale } = useI18n()
  /** Null is not known, such as while solumd does not answer. */
  const [calendars, setCalendars] = useState<number | null>(null), [devices, setDevices] = useState<number | null>(null)
  useEffect(() => {
    let gone = false
    void api.calendars().then(({ accounts }) => { if (!gone) setCalendars(accounts.filter(account => account.enabled).flatMap(account => [...account.calendars, ...account.taskLists].filter(one => one.chosen)).length) }).catch(() => {})
    void api.devices().then(({ door, devices: all }) => { if (!gone) setDevices(door.enabled ? all.filter(device => device.may.some(right => right === 'note' || right === 'files')).length : 0) }).catch(() => {})
    return () => { gone = true }
  }, [api])
  const plugins = (data.appPlugins ?? []).filter(plugin => plugin.enabled && plugin.permissions.some(({ name, allowed }) => name === 'records.create' && allowed)).length
  const { connections, privacy, models } = settings, { capture } = useComputer()
  const field = (tab: SettingsSection, key: string) => () => goTo(tab, `settings-${tab}-${key}`)
  const rows: { source: RecordMaker; on: boolean | number | null; hint: MessageKey; go?: () => void }[] = [
    { source: 'calendar', on: calendars, hint: 'Events and tasks of the calendars and task lists that you have chosen. The same one stays one record.', go: openConnections },
    { source: 'device', on: devices, hint: 'Notes, photos and files from a paired device that may send them.', go: openConnections },
    { source: 'plugin', on: plugins, hint: 'Tasks and notes from plugins that may add records.', go: openConnections },
    // The strict gate leaves agents what they may read, and only takes the changes away.
    { source: 'agent', on: connections.mcpServerEnabled && privacy.gateStrictness !== 'strict', hint: 'Each record waits for your yes. With the strict gate, agents cannot ask.', go: field('privacy', 'gateStrictness') },
    { source: 'chat', on: models.autoTaskProposals, hint: 'A task for work that you ask for in Home. Nothing starts without your approval.', go: field('models', 'autoTaskProposals') },
    ...(capture ? [{ source: 'screen', on: data.capture.state !== 'off', hint: 'Pictures and text of the whole screen in use, while recording is on.', go: () => goTo('privacy', 'capture-switch') } as const] : []),
  ]
  return <Group title={t('What adds records by itself')} hint={t('Each has its own switch. To see its records, choose it in One DB under Filters, “Made by”.')}>
    {rows.map(({ source, on, hint, go }) => <Row key={source} label={t(sourceNames[source])} hint={t(hint)}>
      {source === 'screen' && data.capture.state !== 'off' && data.capture.state !== 'recording' ? <RecordingState status={data.capture}/> : <StatusPill tone={on ? 'success' : 'neutral'}>{on === null ? t('Unknown') : typeof on === 'number' && on ? t('On: {count}', { count: formatNumber(locale, on) }) : t(on ? 'On' : 'Off')}</StatusPill>}
      {go && <button type="button" className="btn" aria-label={`${t('Configure')}: ${t(sourceNames[source])}`} onPointerDown={event => event.preventDefault()} onClick={go}>{t('Configure')}</button>}
    </Row>)}
  </Group>
}
