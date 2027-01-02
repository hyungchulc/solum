import { useId, useState, type ComponentProps, type ReactNode } from 'react'
import { canChoosePath, choosePath } from '../choosePath'
import { useComputer } from '../computer'
import { useI18n } from '../i18n'
import { useAction } from './ui'

/** Opens the window of the system, and hands on the path of what is picked there. Where there is no such window, nothing is shown. */
export function ChoosePath({ name, start, files, disabled, chosen }: { /** Of the field that it fills. */ name: string; start: string; files?: boolean; disabled?: boolean; chosen: (path: string) => void }) {
  const { t } = useI18n(), { system } = useComputer(), { run, busy, error } = useAction()
  if (!canChoosePath(system, files)) return null
  return <><button type="button" className="btn" aria-label={t('Choose {item}', { item: name })} disabled={disabled || !!busy} onClick={() => void run('choose', async () => {
    const path = await choosePath(start, files).catch(() => { throw new Error(t('Desktop action could not be completed.')) })
    if (path) chosen(path)
  })}>{t('Choose…')}</button>{error && <p role="alert" className="basis-full">{error}</p>}</>
}

/** The path of a folder on this computer, to write or to pick. What it holds stands behind the field, such as the button that goes on. */
export function PathField({ label, hint, value, change, files, children, ...input }: {
  label?: string; hint?: string; value: string; change: (path: string) => void; /** It may be a file, too. */ files?: boolean; children?: ReactNode
} & Omit<ComponentProps<'input'>, 'value' | 'onChange' | 'className' | 'type'>) {
  const { t } = useI18n(), { system } = useComputer(), own = useId(), id = input.id ?? own
  const field = <div className="path-field">
    <input className="field" spellCheck={false} placeholder={t(canChoosePath(system, files) ? 'No folder yet' : 'Whole path of the folder')} title={value || undefined} aria-describedby={hint && id + '-hint'} {...input} id={id} value={value} onChange={event => change(event.target.value)}/>
    <ChoosePath name={label ?? input['aria-label'] ?? ''} start={value} files={files} disabled={input.disabled || input.readOnly} chosen={change}/>
    {children}
  </div>
  return label ? <div className="space-y-1"><label htmlFor={id}>{label}</label>{hint && <p id={id + '-hint'} className="muted">{hint}</p>}{field}</div> : field
}

/** Takes the folder of a memory that is there already. */
export function ConnectFolder({ name, busy, connect }: { name: string; busy: boolean; connect: (path: string) => void }) {
  const { t } = useI18n(), [path, setPath] = useState('')
  return <form onSubmit={event => { event.preventDefault(); if (path.trim()) connect(path.trim()) }}>
    <PathField label={t('Existing folder of {name}', { name })} required value={path} change={setPath} disabled={busy}>
      <button className="btn" disabled={busy || !path.trim()} title={t('Connect and activate this folder')}>{t('Connect')}</button></PathField>
  </form>
}
