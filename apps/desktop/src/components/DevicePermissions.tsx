import { onWindowFocus } from '../windowFocus'
import { Fragment, useEffect, useId, useState, type ReactNode } from 'react'
import { appleConnectionClient } from '../appleConnections'
import { useComputer } from '../computer'
import { readDevicePermissions, type PermissionState } from '../devicePermissions'
import { useI18n, type MessageKey } from '../i18n'
import { canRequest, initialPermissions, opensSettings, permissionStatus, permissionEvent, readMacPermissions, requestOrder, type PermissionId } from '../macPermissions'
import { usePermissionChecks } from '../usePermissionChecks'
import { StatusPill } from './ui'

export function DevicePermissionLink() {
  const { t } = useI18n()
  return <button type="button" className="btn" onClick={() => window.dispatchEvent(new Event(permissionEvent))}>{t('Permissions of this computer')}</button>
}

const fallbackStatus = {
  granted: 'Allowed', denied: 'Not allowed', prompt: 'Not asked yet', unknown: 'Unknown', 'not-here': 'Not on this computer',
} as const satisfies Record<PermissionState, MessageKey>

function UnsupportedStatus() {
  const mac = useComputer().system === 'mac'
  const { t } = useI18n()
  const [state, setState] = useState<PermissionState>('unknown')
  const [check, setCheck] = useState(0)
  useEffect(() => {
    let live = true
    void readDevicePermissions().then(next => { if (live) setState(next.find(item => item.id === 'microphone')?.state ?? 'unknown') })
    return () => { live = false }
  }, [check])
  return <div className="flex flex-wrap items-center gap-3 p-3">
    {mac && <div className="basis-full"><strong>{t('Screen Recording')}</strong><p className="muted">{t('System Settings links are for the Mac app.')}</p></div>}
    <strong>{t('Microphone')}</strong><span role="status">{t(fallbackStatus[state])}</span>
    <button type="button" className="btn" onClick={() => setCheck(value => value + 1)}>{t('Check again')}</button>
  </div>
}

interface PermissionPage {
  disabled?: boolean
  reopen?: ReactNode
  restartSelected?: boolean
  feature?: (id: PermissionId) => ReactNode
  selection?: { chosen: ReadonlySet<PermissionId>; change: (next: ReadonlySet<PermissionId>) => void }
}

function MacPermissions({ disabled = false, reopen, restartSelected, feature, selection }: PermissionPage) {
  const { t } = useI18n()
  const id = useId()
  const page = usePermissionChecks(disabled)
  const [local, setLocal] = useState<ReadonlySet<PermissionId>>(() => new Set(initialPermissions))
  const { chosen, change: setChosen } = selection ?? { chosen: local, change: setLocal }
  const order = requestOrder(page.rows, chosen, page.asked)
  const busy = disabled || !!page.active
  const current = page.rows.find(row => row.id === page.active)
  const [services, setServices] = useState(false)
  const core = (id: PermissionId) => initialPermissions.some(key => key === id)
  const device = page.rows.filter(row => core(row.id))
  const connections = page.rows.filter(row => !core(row.id))
  const showServices = connections.length > 0 && (current ? !core(current.id) : services)
  const rows = page.rows.map((row, i) => {
    const selectable = canRequest(row)
    const granted = row.state === 'granted'
    const settings = opensSettings(row, page.asked)
    const description = id + '-' + row.id
    const waiting = row.pending || page.active === row.id
    const needsRestart = row.id === 'screen' && (restartSelected || page.restart || page.asked && !granted)
    return <article aria-labelledby={description + '-name'} key={row.id} className="permission-row border-b py-2 space-y-1 [overflow-wrap:anywhere]">
      {!selection && i === initialPermissions.length && <h4 className="mb-2">{t('Connections')}</h4>}
      <div className="flex flex-wrap items-center gap-2">
        <label className="flex items-center gap-2 min-w-0 flex-1 basis-40">
          <input type="checkbox" aria-describedby={description} disabled={busy || !selectable}
            checked={granted || chosen.has(row.id) && (selectable || !!waiting)}
            onChange={event => {
              const next = new Set(chosen)
              if (event.target.checked) next.add(row.id)
              else next.delete(row.id)
              setChosen(next)
            }}/>
          <strong id={description + '-name'}>{t(row.name)}</strong>
        </label>
        <span role="status"><StatusPill tone={granted ? 'success' : row.state === 'denied' ? 'warning' : 'neutral'}>
          {t(row.status ?? permissionStatus[row.state])}
        </StatusPill></span>
        {(selectable || row.state === 'limited') && <button type="button" className="btn" disabled={busy || waiting}
          aria-describedby={description + '-name'} onClick={() => void page.start([row.id])}>{t(settings ? 'Open System Settings' : 'Allow')}</button>}
      </div>
      <p id={description} className="muted">{row.id === 'accessibility' && row.name !== 'Accessibility' && t('Accessibility') + ' · '}{t(row.purpose)} {row.help && t(row.help)}</p>
      {page.error === row.id && <p role="alert">{t('Apple permission or access check could not be completed. Check again in System Settings.')}</p>}
      {needsRestart && reopen && <div className="flex flex-wrap items-center gap-2">
        <span className="muted">{t('If you already switched Solum on in System Settings, open Solum again.')}</span>
        {!busy && reopen}
      </div>}
      {!selection && granted && feature?.(row.id)}
    </article>
  })
  return <div className={selection ? "setup-permissions" : "space-y-3 p-3"}>
    <p className="muted">{t('Allow all asks for the selected permissions one at a time. You can skip any of them. Recording stays off until you turn it on.')}</p>
    <div className={selection ? 'setup-permission-tools' : 'flex flex-wrap gap-2 items-center'}>
      {selection && connections.length > 0 && <div className="setup-permission-groups" role="group" aria-label={t('Permissions of this computer')}>
        {([false, true] as const).map(group => {
          const items = group ? connections : device
          return <button type="button" key={String(group)} aria-pressed={showServices === group} disabled={busy}
            title={items.map(item => t(item.name)).join(', ')} onClick={() => setServices(group)}>
            {t(group ? 'Connections' : 'This computer')}<small>{items.length}</small>
          </button>
        })}
      </div>}
      {current ? <>
        <button type="button" className="btn" onClick={page.stop}>{t('Stop')}</button>
        {page.external && <button type="button" className="btn" onClick={page.resume}>{t('Continue')}</button>}
        <span role="status">{t(current.name)} · {t('Waiting for the system permission choice.')}</span>
      </> : <>
        <button type="button" className="btn primary" disabled={busy || !order.length} onClick={() => void page.start(order)}>{t('Allow all')}</button>
        <button type="button" className="btn" disabled={busy} onClick={page.recheck}>{t('Check again')}</button>
      </>}
    </div>
    {selection ? <>
      {rows.filter((_, i) => core(page.rows[i]!.id) !== showServices)}
      {!showServices && feature && <div className="setup-feature-list">{device.map(row =>
        row.state === 'granted' && <Fragment key={row.id}>{feature(row.id)}</Fragment>
      )}</div>}
    </> : rows}
  </div>
}

export function DevicePermissions(props: PermissionPage) {
  return appleConnectionClient.here() ? <MacPermissions {...props}/> : <UnsupportedStatus/>
}

/** The collapsed Settings row only checks status when it becomes visible or regains focus. */
export function PermissionSummary() {
  const { t } = useI18n()
  const [missing, setMissing] = useState<MessageKey[]>([])
  useEffect(() => {
    let generation = 0
    const look = async () => {
      const mine = ++generation
      const rows = await readMacPermissions()
      if (generation === mine) setMissing(rows.filter(row => initialPermissions.some(id => id === row.id) &&
        row.state !== 'granted' && row.state !== 'limited').map(row => row.name))
    }
    void look()
    const stopFocus = onWindowFocus(look)
    return () => { generation++; stopFocus() }
  }, [])
  return <div className="flex flex-wrap items-center gap-2 p-3">
    <span className="muted flex-1 basis-48">{missing.length > 0 && t('Check permissions for {items}.', { items: missing.map(item => t(item)).join(', ') })}</span>
    <DevicePermissionLink/>
  </div>
}
