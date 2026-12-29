import { useEffect, useRef, useState, type KeyboardEvent } from 'react'
import { apiOf, type Backups, type BackupSummary, type DatabaseRecovery, type WaitingRecovery } from '../api'
import { useI18n, type MessageKey } from '../i18n'
import { errorText } from '../i18n/said'
import { useBackupWords } from './BackupPanel'
import { errorMessage, Mark, stamp, useAction } from './ui'

/** Why solumd has not decided alone. */
const REASONS: Record<NonNullable<DatabaseRecovery['reason']>,MessageKey> = {
  'identity-unverified':'Solum cannot tell for sure which of the backups are of this workspace, so it restores none by itself.',
  'backup-identity-mismatch':'A backup says that it is of this workspace, but its records are of another one. So Solum restores none by itself.',
  encrypted:'The newest backup is encrypted and needs its passphrase, so Solum cannot restore it by itself.',
  'backup-damaged':'Solum found no undamaged backup that is surely of this workspace, so it restores none by itself. You can still try one, because Solum checks it first.',
  'restore-failed':'Solum tried to restore the newest backup by itself, and that did not work.',
  'folder-unavailable':'The folder for backups is not there. If it is on another disk, connect that, and then look again.',
  'journal-invalid':'Solum cannot read its own note about an earlier repair, so it cannot tell whether the database is damaged. It opens nothing and moves nothing by itself.',
  'recovery-incomplete':'An earlier repair was stopped in the middle.',
}
type Question = {kind:'empty'} | {kind:'restore';shown:Backups;backup:BackupSummary}

/** In place of the app while solumd waits for a choice about a damaged database. `refresh` asks which workspace is open now, and `problem` is why that failed. */
export function RecoveryScreen({waiting,refresh,problem}:{waiting:WaitingRecovery;refresh:()=>Promise<void>;problem:string}) {
  const {t,locale} = useI18n()
  const {contents,gaps,outside} = useBackupWords()
  const api = apiOf(waiting.workspaceKey)
  const {reason,damagedDir,changedAt} = waiting.databaseRecovery
  const [found,setFound] = useState<Backups>()
  const [failure,setFailure] = useState('')
  const [question,setQuestion] = useState<Question>()
  const [passphrase,setPassphrase] = useState('')
  const {run,busy,error} = useAction()
  const heading = useRef<HTMLHeadingElement>(null), group = useRef<HTMLDivElement>(null), asked = useRef<HTMLElement|null>(null)
  const at = (value:string) => stamp(value,locale)
  const date = {date:question?.kind==='restore' ? at(question.backup.createdAt) : '',until:changedAt?at(changedAt):''}
  const ready = found?.restore?.done===false ? found.restore : undefined

  async function load() {
    try { setFound(await api.backups()); setFailure('') } catch (e) { setFound(undefined); setFailure(errorMessage(e)) }
  }
  useEffect(()=>{ void load() },[waiting])
  useEffect(()=>{ heading.current?.focus() },[])
  useEffect(()=>{ if (question) group.current?.focus() },[question])

  function ask(from:HTMLElement,next:Question) { asked.current = from; setPassphrase(''); setQuestion(next) }
  function close() {
    setPassphrase(''); setQuestion(undefined)
    requestAnimationFrame(()=>(asked.current?.isConnected ? asked.current : heading.current)?.focus())
  }
  /** Opens what was chosen, and then the app is there instead of this. */
  async function open() {
    const opened = (await api.openAfterChoice()).open
    await refresh()
    if (opened) requestAnimationFrame(()=>{ if (!document.querySelector('dialog[open]')) document.getElementById('main-content')?.focus() })
  }
  async function act(key:string,action:()=>Promise<unknown>) {
    const done = await run(key,async()=>{
      try { await action() } catch (e) {
        // Another window may have chosen, and then the workspace is open.
        if ((e as {status?:number}).status===409) void refresh()
        throw e
      }
    })
    await load()
    // What was typed stays for another try. When this is still here after all, the backup is ready and waits, or was taken back.
    if (done) { setPassphrase(''); setQuestion(undefined); requestAnimationFrame(()=>heading.current?.focus()) }
    else (group.current ?? heading.current)?.focus()
  }
  const escape = (event:KeyboardEvent) => { if (event.key==='Escape' && !busy && !event.nativeEvent.isComposing) { event.stopPropagation(); close() } }
  const card = {ref:group,role:'group',tabIndex:-1,className:'card space-y-2 w-full',onKeyDown:escape}

  return <main className="h-full overflow-y-auto p-6"><div className="mx-auto max-w-2xl space-y-5">
    <Mark width={40}/>
    <h1 ref={heading} tabIndex={-1}>{t(reason==='journal-invalid'?'Solum has not opened your database':'Solum found a damaged database')}</h1>
    {reason!=='journal-invalid' && <p>{t('The file with your records, chats and settings is damaged, so Solum has not opened it.')}</p>}
    {reason && <p>{t(REASONS[reason])}</p>}
    <p>{t('Nothing is deleted, and nothing happens until you choose.')}</p>
    <p className="muted">{damagedDir ? t('The damaged database is kept in the folder {folder} of your workspace {workspace}. Solum does not delete it.',{folder:damagedDir,workspace:waiting.workspaceDir})
      : t('The database is still where it was, in your workspace {workspace}. Whatever you choose, Solum sets it aside there and does not delete it.',{workspace:waiting.workspaceDir})}
      {changedAt && ' '+t('It was last changed on {date}.',{date:at(changedAt)})}</p>
    {(failure||error||problem) && <p role="alert">{failure||error||problem}</p>}
    <p role="status" className={busy?'':'sr-only'}>{busy==='restore'?t('Checking the backup and opening your workspace…'):busy&&busy!=='cancel'?t('Opening your workspace…'):''}</p>

    {ready ? <div {...card} aria-label={t('Restore')}>
      <p>{t('You have chosen the backup from {date}. It is ready, but not in place yet.',{date:at(ready.backup.createdAt)})}</p>
      {ready.problem && <p role="alert">{t('The last try did not work, and nothing was changed.')} {errorText(ready.problem,ready.problemText,locale)}</p>}
      <p className="muted">{t('If trying again does not help, quit Solum and open it again. It goes on with your choice then.')}</p>
      <div className="actions"><button type="button" className="btn" disabled={!!busy} onClick={()=>void act('cancel',()=>api.cancelRestore(ready.id))}>{t('Cancel the restore')}</button>
        <button type="button" className="btn primary" disabled={!!busy} onClick={()=>void act('open',open)}>{t('Try again')}</button></div>
    </div> : <>
      <section className="space-y-2" aria-labelledby="recovery-backups"><h2 id="recovery-backups">{t('Restore a backup')}</h2>
        {found && (found.folder ? <p className="muted">{t('From the folder {folder}',{folder:found.folder})}</p> : <p>{t('Solum does not know any folder for backups.')}</p>)}
        {found?.folder && !found.backups.length && <p>{t('There are no backups in this folder yet.')}</p>}
        {!!found?.backups.length && <ul className="space-y-2" aria-label={t('Backups')}>{found.backups.map(item=><li key={item.name} className="flex flex-wrap items-center gap-2">
          {'problem' in item ? <span className="flex-1 min-w-40">{item.name}<br/><span className="muted">{errorText(item.problem,item.text,locale)}</span></span> : <>
            <span className="flex-1 min-w-40">{at(item.createdAt)} <span className="chip">{t(item.scheduled?'Scheduled':'Yours')}</span>{found.workspaceId && item.workspaceId!==found.workspaceId && <> <span className="chip">{t('Of another workspace')}</span></>}
              <br/><span className="muted">{contents(item)}</span>{gaps(item)}</span>
            <button type="button" className="btn" disabled={!!busy} aria-label={t('Restore {name}',{name:item.name})} onClick={event=>ask(event.currentTarget,{kind:'restore',shown:found,backup:item})}>{t('Restore…')}</button></>}
          {question?.kind==='restore' && question.backup.name===item.name && <div {...card} aria-label={t('Restore this backup?')}>
            <p>{t('Your workspace is then as it was in the backup from {date}: records, chats, files, settings and the memory in the workspace.',date)}</p>
            <p><strong>{changedAt && changedAt>question.backup.createdAt ? t('What came after that, up to {until}, is missing.',date) : t('What came after that is missing.')}</strong> {t('Solum cannot get it out of the damaged database.')}</p>
            {found.workspaceId && question.backup.workspaceId!==found.workspaceId && <p className="warning rounded-lg p-3">{t('This is a backup of another workspace, so its records are not the ones of this one.')}</p>}
            {gaps(question.backup)}{outside(question.backup)}
            <p>{t('Files, recordings and memory pages of now are set aside in the workspace, and not deleted.')}</p>
            <p>{t('Messengers, MCP servers, jobs and what you had allowed are off afterwards. Settings, Advanced, Backups lists it. What you had switched off since the backup may be on again, so look at your settings.')}</p>
            {question.backup.encrypted && <><label className="block">{t('Passphrase of this backup')}<input className="field" type="password" autoComplete="off" spellCheck={false} value={passphrase} disabled={!!busy} onChange={event=>setPassphrase(event.target.value)}/></label>
              <p className="muted">{t('It is the one that was set when this backup was made. Solum puts a copy without encryption into your workspace, where nothing is encrypted, and does not keep the passphrase.')}</p></>}
            <p className="muted">{t('Close agents that are connected to Solum first. Solum checks every file of the backup before it changes anything.')}</p>
            <div className="actions"><button type="button" className="btn" disabled={!!busy} onClick={close}>{t('Cancel')}</button>
              <button type="button" className="btn danger" disabled={!!busy||(question.backup.encrypted&&!passphrase)} onClick={()=>void act('restore',async()=>{
                await api.restoreBackup(question.shown,question.backup,...(question.backup.encrypted?[passphrase]:[])); await open()
              })}>{t('Restore this backup')}</button></div>
          </div>}
        </li>)}</ul>}
        <button type="button" className="btn" disabled={!!busy} onClick={()=>void refresh()}>{t('Look again')}</button>
      </section>
      <section className="space-y-2" aria-labelledby="recovery-empty"><h2 id="recovery-empty">{t('Go on without your records')}</h2>
        <p className="muted">{t('Solum starts with an empty workspace, as on a new computer.')}</p>
        <button type="button" className="btn" disabled={!!busy} onClick={event=>ask(event.currentTarget,{kind:'empty'})}>{t('Start with an empty workspace…')}</button>
        {question?.kind==='empty' && <div {...card} aria-label={t('Start with an empty workspace?')}>
            <p><strong>{t('All your records, chats and settings are missing then.')}</strong> {t('They are only in your backups and, as far as it can still be read, in the damaged database.')}</p>
            <p>{t('Files and memory pages in your workspace folder stay where they are. The backups stay too, and you can restore one later in Settings, Advanced, Backups.')}</p>
            <div className="actions"><button type="button" className="btn" disabled={!!busy} onClick={close}>{t('Cancel')}</button>
              <button type="button" className="btn danger" disabled={!!busy} onClick={()=>void act('empty',async()=>{ await api.chooseEmpty(); await open() })}>{t('Start with an empty workspace')}</button></div>
          </div>}
      </section></>}
  </div></main>
}
