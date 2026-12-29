import { useEffect, useRef, useState, type ReactNode } from 'react'
import type { AgentSheet, InboxState, InboxTask, SheetNote } from '../api'
import { useApi } from '../workspace'
import { formatNumber, useI18n, type MessageKey } from '../i18n'
import { errorText } from '../i18n/said'
import { SHEET_SECRET, SHEET_TAB, sheetLink, sheetScript, sheetSetupText, webAppLink } from '../../../../packages/core/src/adapters/agentSheetScript'
import { CopyText, Disclosure, Toggle, stamp, useAction, type StatusTone } from './ui'

type Agent = InboxState['agents'][number]

export function sheetPill(sheet:AgentSheet|undefined,agentsOff:boolean):{label:MessageKey;tone:StatusTone} {
  if (!sheet || !sheet.webApp && !sheet.restored) return {label:'Not set up yet',tone:'neutral'}
  if (!sheet.secret) return {label:'Needs a new secret',tone:'warning'}
  if (!sheet.enabled) return {label:'The sheet is off',tone:'neutral'}
  if (agentsOff) return {label:'Cannot come in now',tone:'neutral'}
  return sheet.problem ? {label:'Could not look into the sheet',tone:'warning'} : {label:'The sheet is on',tone:'success'}
}

const NOTES: Record<SheetNote['kind'],MessageKey> = {
  gone: 'The row of this task is gone from the sheet. Solum does not write it again by itself.',
  twice: 'This task stands twice in the sheet, so Solum takes nothing from there. Delete one of the two rows.',
  status: 'Status says “{status}” in the sheet, which is none of the agreed words. Solum took nothing from the row:',
  empty: 'Status says “{status}” in the sheet, but there is no answer. Solum took nothing from the row:',
  other_id: 'The answer in this row has the ID of another task, so Solum did not take it:',
  changed: 'Somebody has changed the row after the answer came. The first answer stays. The sheet says now:',
  task: 'The task in the sheet is no longer what you wrote. Somebody has changed it there.',
  cut: 'The answer is longer than Solum takes. The rest is only in the sheet.',
  formula: 'The cell of the answer has a formula in it. This is only what it showed.',
  still: 'The sheet does not say yet that this task is over. {name} can still take it there or go on with it.',
  no_id: 'The answer does not say for which task it is, so check that it fits.',
}
/** Nothing goes on with these until the user does something. */
const STUCK = new Set<SheetNote['kind']>(['gone','twice','status','empty','other_id'])

/** What does not look as agreed in the sheet. `show` is for what somebody has written there. */
export function SheetNotes({task,name,show}:{task:InboxTask;name:string;show:(text:string)=>ReactNode}) {
  const {t} = useI18n(), open = task.state==='waiting'||task.state==='claimed'
  return <>{task.sheetNotes?.map(({kind,status,text},index)=><div key={kind+index} className="warning rounded-lg p-2 space-y-1">
    <p>{t(NOTES[kind],{status:status??'',name})}</p>
    {text && <div className="text-[color:var(--label-primary)]">{show(text)}</div>}
    {open && STUCK.has(kind) && <p>{t('Put it right in the sheet, or cancel the task.')}</p>}
  </div>)}</>
}

/** The one time that the secret is there to see. */
function NewSecret({agent,secret,forget}:{agent:Agent;secret:string;forget:()=>void}) {
  const {t} = useI18n(), box = useRef<HTMLDivElement>(null)
  useEffect(()=>box.current?.focus(),[secret])
  return <div ref={box} tabIndex={-1} role="group" aria-label={t('Secret for the sheet of {name}',{name:agent.name})} className="warning rounded-lg p-3 space-y-2">
    <p>{t('This secret is shown only now. When this view closes and you do not have it, make a new one.')}</p>
    <CopyText text={secret}/>
    <p>{t('It belongs only into the script properties. Never put it into the sheet or into a chat: {name} does not need it.',{name:agent.name})}</p>
    <div className="actions"><button className="btn" onClick={forget}>{t('I have put it there')}</button></div>
  </div>
}

/** Everything about the way through a Google Sheet, on the card of an agent. `secret` is empty when the user has just chosen this way, so that the focus goes on here. */
export function SheetPart({agent,secret,shown,made,forget}:{agent:Agent;secret?:string;shown:(state:InboxState)=>void;made:(answer:InboxState&{id:string;secret?:string})=>void;forget:()=>void}) {
  const api = useApi(), {t,locale} = useI18n(), {busy,error,run} = useAction()
  const {sheet,name,kind,sheetRowsLeft:left} = agent
  const [link,setLink] = useState(''), [webApp,setWebApp] = useState(sheet?.webApp??''), [asking,setAsking] = useState(false), [note,setNote] = useState('')
  const address = useRef<HTMLInputElement>(null)
  const act = (key:string,work:()=>Promise<InboxState>) => run(key,async()=>{ setNote('');shown(await work()) })
  const switchOn = () => void act('switch',()=>api.switchSheet(agent.id,{enabled:true,webApp:webApp.trim()||undefined}))
  const renew = () => void run('secret',async()=>{ made(await api.renewSheetSecret(agent.id));setAsking(false) })
  const clear = () => void run('clear',async()=>{ const answer = await api.clearSheet(agent.id);shown(answer);setNote(t('Cleared rows: {count}',{count:formatNumber(locale,answer.cleared)})) })
  const viaSheet = agent.token==='sheet'
  return <div className="space-y-3">
    {!!left && <div className="warning rounded-lg p-2 space-y-2"><p>{t('Texts of tasks may still stand in a sheet that Solum no longer reaches: {count}. Delete them there. {name} can still find them.',{count:formatNumber(locale,left),name})}</p>
      <button className="btn" disabled={!!busy} onClick={()=>void act('gone',()=>api.forgetSheetRows(agent.id))}>{t('They are gone')}</button></div>}
    {viaSheet && <p className={sheet?.enabled?'muted':undefined}>{t('Google and everyone who can open the sheet can read the tasks and the answers. Everyone who can edit it can also change them, or leave a task for {name}. So share it with nobody else. The texts stay there until you clear them, and Google keeps earlier versions of the sheet even then.',{name})}</p>}
    {viaSheet && !sheet && <form className="space-y-1" onSubmit={e=>{ e.preventDefault();void run('choose',async()=>{ made(await api.chooseSheet(agent.id,link.trim()));setLink('') }) }}>
      <label className="block space-y-1"><span>{t('Link of a new, empty Google Sheet')}</span>
        <span className="flex gap-2"><input className="field" type="url" required spellCheck={false} autoFocus={secret===''} placeholder={sheetLink('…')} value={link} disabled={!!busy} onChange={e=>setLink(e.target.value)}/>
          <button className="btn" disabled={!!busy||!link.trim()}>{t('Next')}</button></span></label>
      <p className="muted">{t('Make it in your own Google account. Nothing goes there yet.')}</p>
    </form>}
    {sheet && <>
      {sheet.restored && !sheet.secret && <p className="warning rounded-lg p-2">{t('A backup was restored, so Solum does not write into the sheet by itself. Make a new secret below. Tasks from before may still stand there, and {name} can take them until the sheet is on again.',{name})}</p>}
      {sheet.webApp && sheet.secret && <div className="flex items-center gap-2 flex-wrap"><span>{t(busy==='switch'?'Asking Google…':'Look into the sheet and write tasks there')}</span>
        <span className="ml-auto"><Toggle label={t('Use the Google Sheet for {name}',{name})} checked={sheet.enabled} disabled={!!busy} onChange={on=>on?switchOn():void act('switch',()=>api.switchSheet(agent.id,{enabled:false}))}/></span></div>}
      {sheet.enabled && <p className="muted">{t('Solum has looked: {time}.',{time:sheet.lookedAt?stamp(sheet.lookedAt,locale):t('Never')})}{' '}{sheet.nextAt ? t('Next time: {time}.',{time:stamp(sheet.nextAt,locale)}) : t('It looks again once you leave a task.')}</p>}
      {sheet.enabled && sheet.problem && <p role="alert">{errorText(sheet.problem.error,sheet.problem.text,locale)}</p>}
      {sheet.strangers>0 && <p className="warning rounded-lg p-2">{t('Tasks wait in the sheet that are not from this Solum: {count}. {name} may take them. Look into the sheet.',{count:formatNumber(locale,sheet.strangers),name})}</p>}
      {sheet.enabled && <div className="actions"><button className="btn" disabled={!!busy} onClick={()=>void act('look',()=>api.lookIntoSheet(agent.id))}>{t('Look now')}</button>
        {sheet.finished>0 && <button className="btn max-w-full whitespace-normal" disabled={!!busy} onClick={clear}>{t(busy==='clear'?'Clearing…':'Clear finished tasks from the sheet ({count})',{count:formatNumber(locale,sheet.finished)})}</button>}</div>}
      {note && <p role="status">{note}</p>}
      <Disclosure title={t('Set up the sheet')} defaultOpen={!sheet.enabled||agent.lastRoute!=='sheet'}>
        <ol className="space-y-3 list-decimal ps-5">
          <li className="space-y-1"><p>{t('Make a new project at script.google.com and put this script there in place of what it shows. Do not open the script from inside the sheet: everyone who can edit the sheet could then read the secret.')}</p>
            <div className="[&_pre]:max-h-40 [&_pre]:overflow-auto"><CopyText text={sheetScript(sheetIdOf(sheet.link))}/></div></li>
          <li className="space-y-2"><p>{t('In the settings of that project, under Script Properties, add a property with the name {name} and the secret as its value.',{name:SHEET_SECRET})}</p>
            {secret ? <NewSecret agent={agent} secret={secret} forget={()=>{ address.current?.focus();forget() }}/> : asking ? <div role="group" aria-label={t('New secret')} className="space-y-2"><p>{t('The sheet is off until you have put the new secret into the script and switch it on again. Tasks in it stay.')}</p>
              <div className="actions"><button className="btn" autoFocus disabled={!!busy} onClick={()=>setAsking(false)}>{t('Cancel')}</button><button className="btn" disabled={!!busy} onClick={renew}>{t('Make a new secret')}</button></div></div>
              : <button className="btn" disabled={!!busy} onClick={()=>sheet.enabled?setAsking(true):renew()}>{t('New secret')}</button>}</li>
          <li><p>{t('Choose Deploy > New deployment > Web app. Execute as: Me. Who has access: Anyone. Google asks you to let your own script edit your spreadsheets, and may warn that it has not checked the script. “Anyone” means that everybody can call the address, but the script does nothing without the secret.')}</p></li>
          <li><form className="space-y-1" onSubmit={e=>{ e.preventDefault();switchOn() }}>
            <label className="block space-y-1"><span>{t('Address of the web app that Google shows then')}</span>
              <span className="flex gap-2 flex-wrap"><input ref={address} className="field flex-1" type="url" required spellCheck={false} placeholder={webAppLink('…')} value={webApp} disabled={!!busy} onChange={e=>setWebApp(e.target.value)}/>
                <button className="btn primary" disabled={!!busy||!sheet.secret||!webApp.trim()}>{t(busy==='switch'?'Asking Google…':'Check and switch on')}</button></span></label>
            <p className="muted">{t('Solum then makes the tab “{tab}”, writes your tasks into it, and looks for answers every minute while a task is open.',{tab:SHEET_TAB})}</p></form></li>
          <li className="space-y-1"><p>{t('Copy this text into the chat with {name}. {name} uses its own Google connection and needs no secret.',{name})}</p>
            <div className="[&_pre]:max-h-60 [&_pre]:overflow-auto"><CopyText text={sheetSetupText(kind,locale,sheetIdOf(sheet.link))}/></div></li>
        </ol>
        <p className="muted">{t('Nobody has tried this with a real Google account or a real agent yet. It follows the documentation of Google and what others have written, so something can look different.')}</p>
      </Disclosure>
    </>}
    {error && <p role="alert">{error}</p>}
  </div>
}

const sheetIdOf = (link:string) => link.split('/')[5]!
