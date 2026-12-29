import { useState } from 'react'
import type { Backups } from '../api'
import { useApi } from '../workspace'
import { useI18n } from '../i18n'
import { isLongEnough, normalPassphrase, PASSPHRASE_LEAST } from '../../../../packages/core/src/backup/passphrase'

/** Turns encryption of new backups on, off, or to another passphrase. That is in here only while its form is open. */
type Props = {found:Backups;busy:string;act:(key:string,action:()=>Promise<string>)=>Promise<void>}
export function BackupEncryption(props:Props) {
  const {found} = props
  // Reset the form immediately on a changed backup identity, without a mount-time passive close effect.
  return <BackupEncryptionForm key={JSON.stringify([found.workspace,found.folder,found.encryption])} {...props}/>
}

function BackupEncryptionForm({found,busy,act}:Props) {
  const api = useApi(), {t} = useI18n()
  const [open,setOpen] = useState<'set'|'stop'>()
  const [first,setFirst] = useState(''), [again,setAgain] = useState('')
  const {encryption} = found
  const close = () => { setOpen(undefined); setFirst(''); setAgain('') }
  const differs = normalPassphrase(first)!==normalPassphrase(again)
  return <div className="space-y-2">
    <p>{encryption ? t('New backups are encrypted with your passphrase.') : t('New backups are not encrypted. Anyone who can open the folder can read them.')}</p>
    {!open && <div className="actions">
      <button type="button" className="btn" disabled={!!busy} onClick={()=>setOpen('set')}>{encryption ? t('Change the passphrase…') : t('Encrypt new backups…')}</button>
      {encryption && <button type="button" className="btn" disabled={!!busy} onClick={()=>setOpen('stop')}>{t('Stop encrypting…')}</button>}
    </div>}
    {open==='set' && <form role="group" aria-label={t('Passphrase for new backups')} className="card space-y-2" onSubmit={event=>{
      event.preventDefault()
      if (busy || differs || !isLongEnough(first)) return
      const words = first
      close()
      void act('encrypt',async()=>{ await api.encryptBackups(words,encryption); return t('New backups are encrypted with this passphrase from now on.') })
    }}>
      <p className="warning rounded-lg p-3">{t('Nobody can recover this passphrase, and Solum does not keep it. Without it, the backups that are made with it cannot be opened. Write it down, and keep it somewhere else than the backups.')}</p>
      <p>{t('Only new backups change. Backups that are there already stay as they are: one without encryption can still be read by anyone, and an encrypted one keeps the passphrase that it was made with.')}</p>
      <p className="muted">{t('Scheduled backups are made without asking for it. You need it only to restore.')}</p>
      <label className="block">{t('Passphrase')}<input className="field" type="password" autoComplete="new-password" spellCheck={false} value={first} disabled={!!busy} onChange={event=>setFirst(event.target.value)}/></label>
      <label className="block">{t('The same passphrase again')}<input className="field" type="password" autoComplete="new-password" spellCheck={false} value={again} disabled={!!busy} onChange={event=>setAgain(event.target.value)}/></label>
      <p className="muted" role="status">{again && differs ? t('The two are not the same.') : isLongEnough(first) ? '' : t('The passphrase needs at least {count} characters. Several words that do not belong together are best.',{count:PASSPHRASE_LEAST})}</p>
      <div className="actions"><button type="button" className="btn" disabled={!!busy} onClick={close}>{t('Cancel')}</button>
        <button className="btn primary" disabled={!!busy||differs||!isLongEnough(first)}>{t('Use for new backups')}</button></div>
    </form>}
    {open==='stop' && encryption && <div role="group" aria-label={t('Stop encrypting new backups?')} className="card space-y-2">
      <p>{t('Anyone who can open the folder can then read the new backups. The encrypted ones stay encrypted, and each still needs the passphrase that it was made with.')}</p>
      <div className="actions"><button type="button" className="btn" disabled={!!busy} onClick={close}>{t('Cancel')}</button>
        <button type="button" className="btn danger" disabled={!!busy} onClick={()=>{ close(); void act('encrypt',async()=>{ await api.stopEncryptingBackups(encryption); return t('New backups are not encrypted from now on.') }) }}>{t('Stop encrypting')}</button></div>
    </div>}
  </div>
}
