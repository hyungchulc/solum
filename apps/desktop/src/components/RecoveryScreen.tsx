import {useEffect,useRef,useState} from 'react'
import {AlertTriangle,RefreshCw} from 'lucide-react'
import {apiOf,currentDesktopWorkspace,verifiedRecoveryJournal,type BackupSummary,type Bootstrap,type RecoveryBackups,type WaitingRecovery,type RestoreStatus} from '../api'
import {managedDaemonGeneration,managedDaemonSnapshot,usesManagedDaemon} from '../daemonConnection'
import {intlLocale,useI18n,type MessageKey,type SupportedLocale} from '../i18n'
import type {DatabaseRecovery} from '../../../../packages/core/src/db/recovery'
import {errorMessage,Mark} from './ui'
import {formatBytes} from './StoragePanel'

const reasons:Record<NonNullable<DatabaseRecovery['reason']>,MessageKey>={
  'identity-unverified':'The workspace identity could not be verified.',
  'backup-identity-mismatch':'The available backup belongs to another or an unverified workspace.',
  encrypted:'An encrypted backup requires its passphrase.',
  'backup-damaged':'The backup could not be verified.',
  'restore-failed':'The backup could not be restored safely.',
  'folder-unavailable':'The backup folder could not be opened.',
  'no-backup':'No backup is available to restore: no backup folder is set, or it has no backups.',
  'journal-invalid':'The recovery journal could not be verified.',
  'recovery-incomplete':'Recovery was interrupted and needs review.',
}
const timeOf=(locale:SupportedLocale,value:unknown)=>typeof value==='string'&&Number.isFinite(Date.parse(value))?new Intl.DateTimeFormat(intlLocale(locale),{dateStyle:'medium',timeStyle:'short'}).format(new Date(value)):undefined
const text=(value:unknown)=>typeof value==='string'?value:''

type Listed={scope:string;epoch:number;value:RecoveryBackups}
type Choice={scope:string;epoch:number;workspace:string;workspaceKey:string;journal:string;generation:number;workspaceId:string}
type Question=Choice & ({kind:'restore';folder:string;backup:BackupSummary}|{kind:'empty'})
type Pending={workspaceKey:string;generation:number;journal:string;name?:string;empty:boolean;uncertain?:boolean}
const backupName=(value:unknown):value is string=>typeof value==='string'&&/^solum-backup-\d{8}-\d{6}(?:-\d{1,3})?$/.test(value)
const manifestDigest=(value:unknown):value is string=>typeof value==='string'&&/^[0-9a-f]{64}$/.test(value)
function ownedBackup(list:RecoveryBackups,backup:BackupSummary):boolean{
  return typeof list.workspaceId==='string'&&!!list.workspaceId&&backup.workspaceId===list.workspaceId&&
    backupName(backup.name)&&manifestDigest(backup.digest)
}
function verifiedReceipt(restore:RestoreStatus|undefined|null,journal:string,name?:string,digest?:string):boolean{
  const confirmation=restore?.recoveryConfirmation
  return !!(restore&&restore.done===false&&!restore.problem&&confirmation&&typeof restore.id==='string'&&!!restore.id&&
    confirmation.id===restore.id&&backupName(restore.backup?.name)&&manifestDigest(restore.backup?.digest)&&
    confirmation.backup===restore.backup.name&&confirmation.digest===restore.backup.digest&&confirmation.journal===journal&&
    (confirmation as {workspaceId?:unknown}).workspaceId===restore.backup.workspaceId&&!!restore.backup.workspaceId&&
    (name===undefined||name===restore.backup.name)&&(digest===undefined||digest===restore.backup.digest))
}
/** Recovery choices require a matched, current managed journal, pinned
 * identity and generation. Without every proof the status is read-only.
 * The first click selects a snapshot, the second explicitly confirms it. */
export function RecoveryScreen({waiting,refresh,refreshing,problem}:{waiting:WaitingRecovery;refresh:()=>Promise<void>;refreshing:boolean;problem:string}){
  const {t,locale}=useI18n()
  const heading=useRef<HTMLHeadingElement>(null),questionHeading=useRef<HTMLHeadingElement>(null)
  const [list,setList]=useState<Listed>(),[listError,setListError]=useState<{scope:string;message:string}>()
  const [attempt,retry]=useState(0),newest=useRef(0),listing=useRef<Listed|undefined>(undefined),live=useRef(true),dispatching=useRef(false)
  const [question,setQuestion]=useState<Question>(),[passphrase,setPassphrase]=useState(''),[busy,setBusy]=useState(false)
  const [pending,setPending]=useState<Pending>(),[choiceError,setChoiceError]=useState('')
  const choiceButton=useRef<HTMLElement|null>(null)
  const recovery=waiting.databaseRecovery
  const canList=!!waiting.workspaceKey&&!!waiting.workspaceDir
  const generation=usesManagedDaemon()?managedDaemonGeneration():undefined
  const scope=JSON.stringify([waiting.workspaceKey,waiting.workspaceDir,recovery?.at,waiting.backupFolder,waiting.recoveryJournal,waiting.readOnly,waiting.restartRequired,generation])
  const currentScope=useRef(scope);currentScope.current=scope
  const currentWaiting=useRef(waiting);currentWaiting.current=waiting
  useEffect(()=>{live.current=true;return()=>{live.current=false;listing.current=undefined;newest.current++}},[])
  const closeQuestion=(focus=false)=>{setQuestion(undefined);setPassphrase('');if(focus)queueMicrotask(()=>choiceButton.current?.isConnected&&choiceButton.current.focus())}
  useEffect(()=>{closeQuestion();setChoiceError('');heading.current?.focus()},[scope])
  useEffect(()=>{if(question)questionHeading.current?.focus()},[question])
  useEffect(()=>{
    const stop=new AbortController(),epoch=++newest.current
    listing.current=undefined;setList(undefined);setListError(undefined)
    if(!canList)return
    void apiOf(waiting.workspaceKey).recoveryBackups(stop.signal).then(value=>{
      if(stop.signal.aborted||currentScope.current!==scope||newest.current!==epoch)return
      if(value?.recoveryOnly!==true||value.workspace!==waiting.workspaceDir||!Array.isArray(value.backups)){
        setListError({scope,message:t('The backup list could not be matched to this recovery. Refresh to check again.')});return
      }
      const next={scope,epoch,value};listing.current=next;setList(next)
    }).catch(failure=>{if(!stop.signal.aborted&&currentScope.current===scope&&newest.current===epoch)setListError({scope,message:errorMessage(failure)})})
    return()=>stop.abort()
  // A language change translates labels; no additional read is necessary.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  },[scope,attempt])
  const listed=list?.scope===scope&&list.epoch===newest.current?list.value:undefined
  const failure=listError?.scope===scope?listError.message:undefined
  const reason=recovery?.reason&&Object.hasOwn(reasons,recovery.reason)?t(reasons[recovery.reason]):t('A recovery choice is required before Solum can open this workspace.')
  const when=timeOf(locale,recovery?.at)
  const folder=listed?.folder??waiting.backupFolder??recovery?.folder
  const journal=waiting.recoveryJournal
  const currentPending=pending?.workspaceKey===waiting.workspaceKey&&pending.generation===generation&&(pending.journal===journal||(!journal&&waiting.restartRequired===true&&!pending.uncertain))?pending:undefined
  const alreadyEmpty=waiting.restartRequired===true&&recovery?.outcome==='empty'&&recovery.chosen==='empty'
  // A prior exact ready receipt remains visible after reopening the window.
  // If the daemon no longer publishes a journal, require two matching
  // restartRequired status replies tied to the exact current workspace.
  const receiptJournal=verifiedRecoveryJournal(journal)?journal:
    waiting.restartRequired===true&&listed?.restartRequired===true&&listed.workspaceKey===waiting.workspaceKey&&verifiedRecoveryJournal(listed.restore?.recoveryConfirmation?.journal)?listed.restore!.recoveryConfirmation!.journal:undefined
  const prepared=waiting.restartRequired===true&&listed?.restartRequired===true&&listed.workspaceKey===waiting.workspaceKey&&receiptJournal&&verifiedReceipt(listed.restore,receiptJournal)&&ownedBackup(listed,listed.restore!.backup)?listed.restore:undefined
  // A workspace that was never pinned (no backup was ever made) has no workspace id; the daemon still binds its no-backup waiting state to the exact journal and directory, so only the empty-workspace choice is offered.
  const unpinnedNoBackup=!!listed&&listed.workspaceId===undefined&&recovery?.reason==='no-backup'&&Array.isArray(listed.backups)&&listed.backups.length===0
  const available=!refreshing&&!busy&&!currentPending&&!alreadyEmpty&&waiting.restartRequired!==true&&waiting.readOnly===true&&recovery?.outcome==='awaiting-choice'&&
    generation!==undefined&&managedDaemonSnapshot().state==='ready'&&currentDesktopWorkspace()===waiting.workspaceKey&&verifiedRecoveryJournal(journal)&&!!listed&&
    ((typeof listed.workspaceId==='string'&&!!listed.workspaceId)||unpinnedNoBackup)&&listed.workspaceKey===waiting.workspaceKey&&listed.recoveryJournal===journal&&listed.restartRequired!==true&&listed.restore?.done!==false
  const folderMatches=typeof listed?.folder==='string'&&!!listed.folder&&listed.folder===(waiting.backupFolder??recovery?.folder)
  const check=()=>{
    if(dispatching.current)return
    listing.current=undefined;newest.current++;setList(undefined);closeQuestion();setChoiceError('')
    if(currentPending?.uncertain)setPending(undefined)
    retry(n=>n+1);void refresh()
  }
  function choose(kind:'empty'|'restore',element:HTMLElement,backup?:BackupSummary){
    if(!available||dispatching.current||!list||listing.current!==list||!verifiedRecoveryJournal(journal)||generation===undefined)return
    if(kind==='restore'&&(!backup||!folderMatches||!ownedBackup(list.value,backup)||!list.value.workspaceId))return
    choiceButton.current=element;setPassphrase('');setChoiceError('')
    const base={scope,epoch:list.epoch,workspace:waiting.workspaceDir,workspaceKey:waiting.workspaceKey,journal,generation,workspaceId:typeof list.value.workspaceId==='string'?list.value.workspaceId:''}
    setQuestion(kind==='restore'&&backup?{...base,kind,folder:list.value.folder!,backup:{...backup}}:{...base,kind:'empty'})
  }
  function stillCurrent(q:Question):boolean{
    const next=listing.current,now=currentWaiting.current
    return live.current&&currentScope.current===q.scope&&next?.scope===q.scope&&next.epoch===q.epoch&&newest.current===q.epoch&&
      usesManagedDaemon()&&managedDaemonGeneration()===q.generation&&managedDaemonSnapshot().state==='ready'&&currentDesktopWorkspace()===q.workspaceKey&&
      now.recoveryJournal===q.journal&&now.workspaceKey===q.workspaceKey&&now.workspaceDir===q.workspace&&now.readOnly===true&&now.restartRequired!==true&&
      now.databaseRecovery?.outcome==='awaiting-choice'&&next.value.workspaceKey===q.workspaceKey&&(next.value.workspaceId??'')===q.workspaceId&&
      next.value.recoveryJournal===q.journal&&next.value.workspace===q.workspace&&next.value.restartRequired!==true&&next.value.restore?.done!==false&&
      (q.kind==='empty'||(next.value.folder===q.folder&&next.value.backups.some(item=>!('problem' in item)&&item.name===q.backup.name&&item.digest===q.backup.digest&&ownedBackup(next.value,item))))
  }
  async function confirm(){
    const q=question
    if(!q||dispatching.current||refreshing||!available||!stillCurrent(q)||(q.kind==='restore'&&q.backup.encrypted&&!passphrase)){
      if(q&&!stillCurrent(q)){closeQuestion();setChoiceError(t('Recovery changed. Check its status before choosing again.'))}
      return
    }
    dispatching.current=true;setBusy(true);setChoiceError('')
    const secret=passphrase;closeQuestion()
    try{
      const api=apiOf(q.workspaceKey)
      if(q.kind==='restore'){
        const result=await api.recoveryRestore({workspace:q.workspace,folder:q.folder,name:q.backup.name,digest:q.backup.digest,recoveryJournal:q.journal,...(q.backup.encrypted&&{passphrase:secret})})
        if(!stillCurrent(q))return
        if(result.restartRequired!==true||!verifiedReceipt(result.restore,q.journal,q.backup.name,q.backup.digest)||result.restore.backup.workspaceId!==q.workspaceId)throw new Error(t('The recovery outcome could not be verified.'))
        setPending({workspaceKey:q.workspaceKey,generation:q.generation,journal:q.journal,name:q.backup.name,empty:false})
      }else{
        const result=await api.recoveryEmpty(q.journal)
        if(!stillCurrent(q))return
        if(result.restartRequired!==true||result.recovery?.outcome!=='empty'||result.recovery.chosen!=='empty')throw new Error(t('The recovery outcome could not be verified.'))
        setPending({workspaceKey:q.workspaceKey,generation:q.generation,journal:q.journal,empty:true})
      }
    }catch(error){
      if(!stillCurrent(q))return
      // A timeout or disconnected response is not evidence nothing happened.
      // Require an explicit fresh status read, and never auto-retry a choice.
      setPending({workspaceKey:q.workspaceKey,generation:q.generation,journal:q.journal,empty:false,uncertain:true})
      // Do not display an arbitrary daemon exception that could contain a
      // passphrase or backup data. The journal-bound outcome stays unknown.
      const status=(error as {status?:unknown})?.status
      setChoiceError(status===400?t('The recovery input was refused. Check status and try again only after reviewing your choice.'):t('The recovery outcome could not be verified.'))
    }finally{
      dispatching.current=false
      if(live.current)setBusy(false)
    }
  }
  return <main className="recovery-screen" aria-labelledby="recovery-heading">
    <div className="recovery-content">
      <Mark width={40}/>
      <header className="recovery-heading" data-tauri-drag-region="deep">
        <h1 id="recovery-heading" ref={heading} tabIndex={-1}>{t('Your workspace needs recovery')}</h1>
        <p className="muted">{t('Solum is waiting without opening the database. Captures, jobs, connected agents and chat are unavailable in this state.')}</p>
      </header>
      <section className="card recovery-status" aria-label={t('Recovery status')}>
        <div className="flex items-start gap-3"><AlertTriangle aria-hidden="true"/><div><h2>{t(prepared||alreadyEmpty||currentPending&&!currentPending.uncertain?'Recovery restart required':'Recovery is paused')}</h2><p role="status">{prepared||alreadyEmpty||currentPending&&!currentPending.uncertain?t('The recovery choice is confirmed.'):reason}</p></div></div>
        {when&&<p>{t('Recovery started: {time}',{time:when})}</p>}
        {waiting.workspaceDir&&<p>{t('Workspace')}<span className="recovery-path">{waiting.workspaceDir}</span></p>}
        {text(recovery?.damagedDir)&&<p>{t('Reported damaged-files folder (inside the workspace)')}<span className="recovery-path">{recovery!.damagedDir}</span></p>}
        {text(recovery?.candidate)&&<p>{t('Backup considered')}<span className="recovery-path">{recovery!.candidate}</span></p>}
      </section>
      <section className="card recovery-status" aria-label={t('Available backup information')} aria-busy={canList&&!listed&&!failure}>
        <h2>{t('Available backup information')}</h2>
        {folder&&<p className="recovery-path">{folder}</p>}
        {failure?<p role="alert">{failure}</p>:!listed&&canList?<p role="status" className="muted">{t('Checking backup information…')}</p>:null}
        {listed?.restore?.done===false&&!prepared&&<p role="status">{t('A restore is already prepared. Do not prepare another one until this recovery is resolved.')}</p>}
        {listed&&listed.backups.length===0&&<p className="muted">{t('No backups were listed. The backup folder may be unavailable.')}</p>}
        {!!listed?.backups.length&&<ul className="recovery-backups">
          {listed.backups.slice(0,100).map((backup,index)=>{
            if(!backup||typeof backup.name!=='string')return null
            if('problem' in backup)return <li key={backup.name+index}><strong>{backup.name}</strong><p className="muted">{t('The backup could not be verified.')}</p></li>
            const date=timeOf(locale,backup.createdAt),size=typeof backup.bytes==='number'&&Number.isFinite(backup.bytes)&&backup.bytes>=0?formatBytes(locale,backup.bytes):undefined
            const owner=listed.workspaceId&&backup.workspaceId?(listed.workspaceId===backup.workspaceId?'Backup identity matches the workspace.':'Backup belongs to a different workspace.'):'Backup ownership is not verified.'
            return <li key={backup.name+index}><strong className="recovery-path">{backup.name}</strong><p className="muted">{[date,size,backup.encrypted?t('Encrypted'):undefined].filter(Boolean).join(' · ')}</p><p>{t(owner)}</p>
              {available&&folderMatches&&ownedBackup(listed,backup)&&<button type="button" className="btn" aria-label={t('Restore {name}',{name:backup.name})} onClick={event=>choose('restore',event.currentTarget,backup)}>{t('Restore…')}</button>}</li>
          })}
        </ul>}
        {!!listed&&listed.backups.length>100&&<p className="muted">{t('Showing the first {count} backups.',{count:100})}</p>}
        {!canList&&<p role="alert">{t('The recovery workspace identity is unavailable. No backup request was sent.')}</p>}
      </section>
      {(prepared||currentPending&&!currentPending.uncertain||alreadyEmpty)&&<section className="card recovery-status" role="status" aria-label={t('Recovery restart required')}>
        <h2>{t('Recovery restart required')}</h2>
        {prepared?.backup.name||currentPending?.name?<p>{t('Backup prepared for recovery')}: <strong className="recovery-path">{prepared?.backup.name??currentPending?.name}</strong></p>:<p>{t('The empty workspace choice is prepared.')}</p>}
        <p>{t('Quit Solum and open it again to finish the confirmed recovery. No automatic restart or additional recovery choice will run here.')}</p>
      </section>}
      {question&&question.scope===scope&&<section className="card recovery-status" role="group" aria-labelledby="recovery-confirm-heading" onKeyDown={event=>{if(event.key==='Escape'){event.preventDefault();closeQuestion(true)}}}>
        <h2 id="recovery-confirm-heading" ref={questionHeading} tabIndex={-1}>{t(question.kind==='restore'?'Restore this backup?':'Continue with an empty workspace?')}</h2>
        {question.kind==='restore'?<>
          <strong className="recovery-path">{question.backup.name}</strong>
          {timeOf(locale,question.backup.createdAt)&&<p>{timeOf(locale,question.backup.createdAt)}</p>}
          <p>{t('At the next start, records, chats, files, settings and memory in the workspace will come from this backup. Changes after it may be missing. The damaged copy is kept.')}</p>
          {question.backup.complete===false&&<p role="status">{t('This backup was not complete when it was made.')}</p>}
          {!!question.backup.leftOut?.length&&<details><summary>{t('Files missing when the backup was made: {count}',{count:question.backup.leftOut.length})}</summary><ul className="recovery-backups">{question.backup.leftOut.slice(0,100).map((path,index)=><li key={index} className="recovery-path">{path}</li>)}</ul></details>}
          {!!question.backup.outside?.length&&<p>{t('These folders are elsewhere, so the backup does not have what is in them: {folders}.',{folders:question.backup.outside.map(item=>item.dir).join(', ')})}</p>}
          {question.backup.encrypted&&<><label className="block">{t('Passphrase of this backup')}<input type="password" autoComplete="off" spellCheck={false} className="field" value={passphrase} onChange={event=>setPassphrase(event.target.value)}/></label>
            <p className="muted">{t('The passphrase is used only for this recovery request. Some details of an encrypted backup are unknown until it is opened.')}</p></>}
        </>:<p>{t('At the next start Solum will open an empty workspace, with no recovered records. The damaged files and backups will be kept. Review the available backups before making this choice.')}</p>}
        <p>{t('Review permissions before enabling connected services or automatic work again.')}</p>
        <div className="recovery-notice-actions"><button type="button" className="btn" onClick={()=>closeQuestion(true)}>{t('Cancel')}</button>
          <button type="button" className="btn danger" disabled={!available||!stillCurrent(question)||(question.kind==='restore'&&question.backup.encrypted&&!passphrase)} onClick={()=>void confirm()}>{t(question.kind==='restore'?'Restore at the next start':'Choose empty workspace at next start')}</button></div>
      </section>}
      <div className="recovery-next">
        {available?<><p>{t('Only backups verified as belonging to this workspace can be selected here. Nothing changes until you confirm a recovery choice.')}</p><button type="button" className="btn" onClick={event=>choose('empty',event.currentTarget)}>{t('Continue with an empty workspace…')}</button></>:!prepared&&!currentPending&&!alreadyEmpty?<p>{t('Keep the existing files and backups. This screen is read-only; it will not restore a backup or start an empty workspace until a verified recovery choice is available.')}</p>:null}
        {currentPending?.uncertain&&<p role="alert">{t('The recovery outcome could not be verified. Check recovery status before choosing again.')}</p>}
        {choiceError&&<p role="alert">{choiceError}</p>}
        {busy&&<p role="status">{t('Preparing the confirmed recovery…')}</p>}
        {problem&&<p role="alert">{problem}</p>}
        <button type="button" className="btn primary" disabled={refreshing||busy} onClick={check}><RefreshCw aria-hidden="true"/>{t('Check recovery status')}</button>
      </div>
    </div>
  </main>
}
/** A factual notice after the daemon has recovered. No new model, consent,
 * or persistent acknowledgement is started here. Dismissal belongs to this
 * exact workspace/recovery observation; a later one is shown again. */
export function RecoveryNotice({data,onReview}:{data:Bootstrap;onReview:()=>void}){
  const {t,locale}=useI18n()
  const recovery=data.databaseRecovery
  const [dismissed,setDismissed]=useState('')
  if(!recovery||!['restored','empty'].includes(recovery.outcome))return null
  const key=JSON.stringify([data.workspaceKey,recovery.at,recovery.outcome,recovery.backup?.name,recovery.damagedDir])
  if(dismissed===key)return null
  const when=timeOf(locale,recovery.at)
  return <section className="refresh-notice recovery-notice" role="status" aria-label={t('Database recovery notice')}>
    <div>
      <strong>{t(recovery.outcome==='restored'?'Solum recovered the database from a backup.':'Solum recovered with an empty workspace.')}</strong>
      {when&&<p>{t('Recovery started: {time}',{time:when})}</p>}
      {recovery.backup?.name&&<p>{t('Backup used')}: <span className="recovery-path">{recovery.backup.name}</span></p>}
      {recovery.damagedDir&&<p>{t('Reported damaged-files folder (inside the workspace)')}: <span className="recovery-path">{recovery.damagedDir}</span></p>}
      <p>{t(recovery.outcome==='restored'?'Changes made after this backup may be missing. Review records and settings.':'This workspace starts without recovered records. Keep any damaged copy and backups for review.')}</p>
      <p>{t('Review Privacy & Security and connected services before enabling capture, scheduled work or external access again.')}</p>
    </div>
    <div className="recovery-notice-actions"><button type="button" className="btn" onClick={onReview}>{t('Review privacy settings')}</button><button type="button" className="btn" onClick={()=>setDismissed(key)}>{t('Got it')}</button></div>
  </section>
}
