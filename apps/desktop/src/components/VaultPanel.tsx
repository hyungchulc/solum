import { useEffect, useState, type FormEvent, type KeyboardEvent } from 'react'
import { api, type VaultStatus } from '../api'
import { useI18n } from '../i18n'
import { StatusPill, errorMessage } from './ui'

export const MIN_PASSPHRASE = 8

/** Enter that finishes a Korean syllable must not send the form. */
const composing = (event: KeyboardEvent) => event.nativeEvent.isComposing || event.keyCode === 229

function Passphrase({ id, label, value, onChange, autoComplete = 'current-password' }: {
  id: string; label: string; value: string; onChange: (value: string) => void; autoComplete?: string
}) {
  return <label className="flex flex-col gap-1 min-w-0">{label}
    <input id={id} className="field" type="password" autoComplete={autoComplete} value={value}
      onChange={event => onChange(event.target.value)}
      onKeyDown={event => { if (composing(event) && event.key === 'Enter') event.preventDefault() }}/>
  </label>
}

/** The screen shown instead of the workspace while the vault is locked. */
export function VaultUnlock({ unlocked }: { unlocked: () => void }) {
  const { t } = useI18n()
  const [passphrase, setPassphrase] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  async function submit(event: FormEvent) {
    event.preventDefault()
    if (!passphrase || busy) return
    setBusy(true)
    setError('')
    try {
      await api.unlockVault(passphrase)
      setPassphrase('')
      unlocked()
    } catch (e) {
      setError(errorMessage(e))
    } finally {
      setBusy(false)
    }
  }
  return <main className="loading-screen">
    <form className="card space-y-3 w-80 max-w-full" onSubmit={submit} aria-label={t('Unlock Solum')}>
      <h1>{t('Solum is locked')}</h1>
      <p className="muted">{t('The database and attachments of this workspace are encrypted. Enter the vault passphrase to open them.')}</p>
      <Passphrase id="vault-unlock" label={t('Passphrase')} value={passphrase} onChange={setPassphrase}/>
      {error && <p role="alert">{error}</p>}
      <div className="actions"><button type="submit" className="btn primary" disabled={busy || !passphrase}>{t(busy ? 'Unlocking…' : 'Unlock')}</button></div>
    </form>
  </main>
}

type Mode = 'enable' | 'change' | 'disable' | undefined

/** Settings › Privacy & Security: turn the encrypted vault on or off, lock it, and change its passphrase. */
export function VaultPanel({ locked }: { locked: () => void }) {
  const { t } = useI18n()
  const [status, setStatus] = useState<VaultStatus>()
  const [mode, setMode] = useState<Mode>()
  const [passphrase, setPassphrase] = useState('')
  const [again, setAgain] = useState('')
  const [current, setCurrent] = useState('')
  const [error, setError] = useState('')
  const [done, setDone] = useState('')
  const [busy, setBusy] = useState(false)

  const load = async () => { try { setStatus(await api.vault()) } catch (e) { setError(errorMessage(e)) } }
  useEffect(() => { void load() }, [])

  function open(next: Mode) {
    setMode(next); setPassphrase(''); setAgain(''); setCurrent(''); setError(''); setDone('')
  }

  async function run(work: () => Promise<unknown>, message: string) {
    setBusy(true); setError('')
    try {
      await work()
      setDone(message)
      setMode(undefined); setPassphrase(''); setAgain(''); setCurrent('')
      await load()
    } catch (e) {
      setError(errorMessage(e))
    } finally {
      setBusy(false)
    }
  }

  function submit(event: FormEvent) {
    event.preventDefault()
    if (busy) return
    if (mode === 'disable') return void run(() => api.disableVault(passphrase), t('The vault is off. The database and attachments are stored without encryption again.'))
    if (passphrase !== again) { setError(t('The two passphrases are different.')); return }
    if (passphrase.length < MIN_PASSPHRASE) { setError(t('Use a passphrase of at least {count} characters.', { count: MIN_PASSPHRASE })); return }
    if (mode === 'enable') return void run(() => api.enableVault(passphrase), t('The vault is on. Attachments are encrypted now, and the database is sealed when Solum stops.'))
    if (mode === 'change') return void run(() => api.changeVaultPassphrase(current, passphrase), t('The passphrase was changed.'))
  }

  return <div className="settings-list space-y-3">
    {!status ? !error && <p role="status">{t('Loading…')}</p> : <>
      <div className="flex flex-wrap items-center gap-2">
        <StatusPill tone={status.enabled ? 'success' : 'neutral'}>{t(status.enabled ? 'On' : 'Off')}</StatusPill>
        <span>{status.enabled
          ? t('Attachments encrypted: {encrypted}. Not encrypted: {plain}.', { encrypted: status.attachments.encrypted, plain: status.attachments.plain })
          : t('The database and attachments are stored without encryption.')}</span>
      </div>
      <p className="muted">{t('AES-256-GCM, with a key made from the passphrase by scrypt. The passphrase is never stored. If it is lost, the encrypted data cannot be opened.')}</p>
      <p className="muted">{t('While Solum runs unlocked, it works on the open database. The database is sealed when you lock the vault, and when Solum stops if that is switched on. Memory pages in connected folders are not encrypted.')}</p>
      <div className="actions">
        {!status.enabled && <button type="button" className="btn" disabled={busy} onClick={() => open('enable')}>{t('Turn on encryption…')}</button>}
        {status.enabled && <>
          <button type="button" className="btn" disabled={busy} onClick={() => void run(async () => { await api.lockVault(); locked() }, '')}>{t('Lock now')}</button>
          <button type="button" className="btn" disabled={busy} onClick={() => open('change')}>{t('Change passphrase…')}</button>
          <button type="button" className="btn danger" disabled={busy} onClick={() => open('disable')}>{t('Turn off encryption…')}</button>
        </>}
      </div>
      {status.enabled && <label className="flex items-center gap-2">
        <input type="checkbox" checked={status.sealOnStop} disabled={busy} onChange={event => void run(() => api.setVaultSealOnStop(event.target.checked), '')}/>
        {t('Seal the database when Solum stops')}
      </label>}
      {mode && <form className="space-y-2" onSubmit={submit} aria-label={t(mode === 'enable' ? 'Turn on encryption' : mode === 'change' ? 'Change passphrase' : 'Turn off encryption')}>
        {mode === 'change' && <Passphrase id="vault-current" label={t('Current passphrase')} value={current} onChange={setCurrent}/>}
        <Passphrase id="vault-passphrase" label={t(mode === 'disable' ? 'Passphrase' : 'New passphrase')} value={passphrase} onChange={setPassphrase} autoComplete={mode === 'disable' ? 'current-password' : 'new-password'}/>
        {mode !== 'disable' && <Passphrase id="vault-again" label={t('New passphrase again')} value={again} onChange={setAgain} autoComplete="new-password"/>}
        {mode === 'disable' && <p className="muted">{t('Attachments are decrypted, and the sealed copy of the database is removed.')}</p>}
        <div className="actions">
          <button type="button" className="btn" disabled={busy} onClick={() => open(undefined)}>{t('Cancel')}</button>
          <button type="submit" className={'btn ' + (mode === 'disable' ? 'danger' : 'primary')} disabled={busy || !passphrase || (mode === 'change' && !current)}>
            {t(mode === 'enable' ? 'Turn on encryption' : mode === 'change' ? 'Change passphrase' : 'Turn off encryption')}
          </button>
        </div>
      </form>}
    </>}
    {error && <p role="alert">{error}</p>}
    {done && <p role="status">{done}</p>}
  </div>
}
