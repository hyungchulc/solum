import {Impact,type Status} from './MemoryChoice'
import { useEffect, useId, useState } from 'react'
import { type ForestAnswers, type ForestPreview, type ForestReport, type ForestStatus, type KeeperPreview } from '../api'
import { useApi } from '../workspace'
import { useI18n, type MessageKey } from '../i18n'
import { errorText } from '../i18n/said'
import { timeZones } from './Repeats'
import { CopyText, Disclosure, StatusPill, errorMessage, useAction } from './ui'

const FOREST = '"agent-memory-forest==1.0.0b6"', PLACE = '~/.local/share/agent-memory-forest-program'
/** Into a place of its own, because the Python of Homebrew and of most kinds of Linux refuses `pip install`. The link is in a folder where Solum always looks. `--clear`, because after a try with a Python that was too old the place keeps that one. */
const INSTALL = `python3 -m venv --clear ${PLACE} && ${PLACE}/bin/python -m pip install ${FOREST} && mkdir -p ~/.local/bin && ln -sf ${PLACE}/bin/forest ~/.local/bin/forest`
const ON_WINDOWS = `py -m pip install ${FOREST}`

type Open = {root:string; name:string; timezone:string; main?:boolean; conversations?:ForestAnswers['conversations']; earlier?:boolean; keeper?:ForestAnswers['keeper']}

function Question<T>({question,why,value,options,disabled,change}:{question:MessageKey; why:MessageKey; value:T|undefined; options:[T,MessageKey][]; disabled:boolean; change:(value:T)=>void}) {
  const {t} = useI18n(), group = useId()
  return <fieldset className="space-y-1" disabled={disabled}><legend>{t(question)}</legend><p className="muted">{t(why)}</p>
    {options.map(([option,label])=><label key={label} className="flex items-center gap-2"><input type="radio" name={group} required checked={value===option} onChange={()=>change(option)}/>{t(label)}</label>)}
  </fieldset>
}

/** The questions of `forest setup`. None has an answer before the user gives it, and what would be written is shown first. */
function Setup({current,from,done,cancel}:{current?:Status;from?:ForestStatus['agent']; done:(status:ForestStatus)=>void; cancel?:()=>void}) {
  const api = useApi(), {t} = useI18n()
  const [open,setOpen] = useState<Open>(()=>({root:from?.dir??'',name:from?.name??'Solum',timezone:Intl.DateTimeFormat().resolvedOptions().timeZone}))
  const [approved,setApproved]=useState(false)
  const [shown,setShown] = useState<{answers:ForestAnswers; preview:ForestPreview}>()
  const {busy,error,run} = useAction()
  const change = (next:Partial<Open>) => { setOpen(before=>({...before,...next})); setApproved(false); setShown(undefined) }
  const {root,name,timezone,main,conversations,earlier,keeper} = open
  const answers:ForestAnswers|undefined = root.trim()&&name.trim()&&main!==undefined&&conversations&&(conversations==='none'||earlier!==undefined)&&keeper
    ? {root:root.trim(),name:name.trim(),main,conversations,...(conversations!=='none'&&{earlier}),keeper,...(timezone.trim()&&{timezone:timezone.trim()})} : undefined
  return <form className="space-y-4" aria-label={t('Set up a Memory Forest')} onSubmit={e=>{ e.preventDefault(); if (answers) void run('look',async()=>setShown({answers,preview:(await api.previewForest(answers)).preview})) }}>
    <label className="block space-y-1"><span>{t('Where does the forest live?')}</span><p className="muted">{t('A new or empty folder makes a new forest. The folder of one that is there joins it.')}</p>
      <input className="field" required value={root} disabled={!!busy} spellCheck={false} placeholder={t('Absolute folder path')} onChange={e=>change({root:e.target.value})}/></label>
    <label className="block space-y-1"><span>{t('What is Solum called there?')}</span><input className="field" required maxLength={80} value={name} disabled={!!busy} onChange={e=>change({name:e.target.value})}/></label>
    <Question question="Is Solum your main agent there?" why="The main agent reads the whole forest, also what the other agents keep to themselves." value={main} disabled={!!busy} options={[[true,'Yes'],[false,'No']]} change={main=>change({main})}/>
    <Question<ForestAnswers['conversations']> question="Which chats of Solum come into the forest?" why="Both what you write and the answers. A chat that is kept to models on this computer never does. What came in stays there, also when you delete the chat." value={conversations} disabled={!!busy}
      options={[['all','All, from now on'],['asked','Only those that I mark in Settings, Advanced, under Older chats'],['none','None']]} change={conversations=>change({conversations,earlier:undefined})}/>
    {conversations && conversations!=='none' && <Question question="Do chats from before now come in, too?" why="You had them without a forest in mind." value={earlier} disabled={!!busy} options={[[true,'Yes'],[false,'No']]} change={earlier=>change({earlier})}/>}
    <Question<ForestAnswers['keeper']> question="Who keeps the forest growing?" why="The keeper writes the daily record and files it, every day and with your model budget. You can let Solum do that once it is set up there." value={keeper} disabled={!!busy}
      options={[['other','Another agent'],['nobody','Nobody yet']]} change={keeper=>change({keeper})}/>
    {from?.keeper==='this' && <p className="muted">{t('Solum keeps it now. With either answer it stops doing that, and after this you can let it begin again.')}</p>}
    <label className="block space-y-1"><span>{t('Time zone of a new forest')}</span><select className="field" value={timezone} disabled={!!busy} onChange={e=>change({timezone:e.target.value})}>{timeZones(timezone).map(zone=><option key={zone}>{zone}</option>)}</select></label>
    <div className="actions">{cancel && <button type="button" className="btn" disabled={!!busy} onClick={cancel}>{t('Cancel')}</button>}
      <button className="btn" disabled={!!busy||!answers}>{t(busy==='look'?'Looking…':'Show what would be written')}</button></div>
    {shown && <div role="group" aria-label={t('What would be written')} className="card space-y-2">
      <h3>{t(shown.preview.isNew?'A new forest is made, with this in it:':'This is written into the forest that is there:')}</h3>
      {shown.preview.changes.length ? <ul className="list-disc pl-5">{shown.preview.changes.map(change=><li key={change} className="break-words">{change}</li>)}</ul> : <p>{t('Nothing. Solum is set up there just so.')}</p>}
      <p className="muted">{t('After that, Solum uses this folder as its memory.')}</p>
      {current&&shown.answers.root!==current.rootDir&&<Impact current={current} to={shown.answers.root} place={shown.answers.root} checked={approved} change={setApproved}/>}
      <button type="button" className="btn primary" disabled={!!busy||!!current&&shown.answers.root!==current.rootDir&&!approved} onClick={()=>void run('set',async()=>{
        // Whatever comes of it, what was shown is over.
        setShown(undefined)
        done(await api.setUpForest(shown.answers,shown.preview.digest,current?.instance))
      })}>{t(busy==='set'?'Setting up…':'Set it up')}</button>
    </div>}
    {error && <p role="alert">{error}</p>}
  </form>
}

const CHECKS:Record<string,MessageKey> = {forest:'The forest opens',setup:'Your answers are there',agent:'The forest knows Solum',turns:'Chats come in',finding:'The search works',routine:'The daily record keeps up'}
const STATES:Record<ForestReport['checks'][number]['state'],[MessageKey,'success'|'warning'|'destructive'|'neutral']> = {ok:['OK','success'],todo:['To do','warning'],problem:['Problem','destructive'],skipped:['Not needed','neutral']}

const COMING:Record<ForestAnswers['conversations'],MessageKey> = {all:'All chats come in.',asked:'The chats that you mark come in.',none:'No chats come in.'}

/** Solum becomes the one who keeps the forest only by a yes to exactly what is shown, and takes that over from somebody else only by a second one. */
function Keeper({status,change}:{status:ForestStatus; change:(status:ForestStatus)=>void}) {
  const api = useApi(), {t} = useI18n(), {keeper} = status
  const [shown,setShown] = useState<KeeperPreview>(), [taking,setTaking] = useState(false)
  const {busy,error,run} = useAction()
  const from = shown?.from, recent = shown?.recent
  // Another agent that was only answered at setup has no name to show. A record of a night that is not Solum's says so by itself.
  const another = !!from && !from.name && status.agent?.keeper === 'other'
  const mustTake = !!from || !!recent
  const when = recent ? (recent.when === 'today' ? t('today') : recent.when === 'yesterday' ? t('yesterday') : recent.day) : ''
  return <section className="space-y-2" aria-label={t('Who keeps the forest')}>
    <p>{keeper?.self ? t('Solum keeps this forest. Which passes run, and with which model, is in the Scheduler, in the steps of the nightly run. None runs before you add it there.')
      : keeper?.name ? t('{name} keeps this forest: it writes the daily record and files it.',{name:keeper.name})
      : keeper?.other ? t('Another agent keeps this forest: it writes the daily record and files it.')
      : t('Nobody keeps this forest: no daily record is written, and nothing is filed.')}</p>
    {!keeper?.self && !shown && <div className="actions"><button className="btn" disabled={!!busy} onClick={()=>void run('look',async()=>{ setTaking(false); setShown((await api.previewKeeper()).preview) })}>{t(busy==='look'?'Looking…':'Let Solum keep it')}</button></div>}
    {shown && <div role="group" aria-label={t('Let Solum keep it')} className="card space-y-2">
      <h3>{t('This is written into the forest:')}</h3>
      <ul className="list-disc pl-5">{shown.changes.map(line=><li key={line} className="break-words">{line}</li>)}</ul>
      <p className="muted">{t('No model runs because of this. You choose that for each pass, in the Scheduler.')}</p>
      {recent && <p className="warning rounded-lg p-3">{t('The record of {when} is there, and it is not from Solum. Somebody else seems to keep this forest.',{when})}</p>}
      {from && (from.name || another) && <p className="warning rounded-lg p-3">{from.name ? t('{name} keeps this forest now, and only one agent may. Solum changes its answer in the forest, but cannot switch off what {name} has scheduled for itself. Do that there, or both will write.',{name:from.name})
        : t('Another agent keeps this forest now, and only one agent may. Solum changes its answer in the forest, but cannot switch off what it has scheduled for itself. Do that there, or both will write.')}
        {from.when && ' '+t('It said that it runs: {when}',{when:from.when})}</p>}
      {mustTake && <label className="flex items-center gap-2"><input type="checkbox" checked={taking} disabled={!!busy} onChange={e=>setTaking(e.target.checked)}/>{from?.name ? t('Yes, Solum takes this over from {name}.',{name:from.name}) : t('Yes, Solum takes this over from that agent.')}</label>}
      <div className="actions"><button className="btn" disabled={!!busy} onClick={()=>setShown(undefined)}>{t('Cancel')}</button>
        <button className="btn primary" disabled={!!busy||(mustTake&&!taking)} onClick={()=>void run('keep',async()=>{ setShown(undefined); change(await api.keepForest(shown.digest,from?.id)) })}>{t('Let Solum keep it')}</button></div>
    </div>}
    {error && <p role="alert">{error}</p>}
  </section>
}

function Agent({status,change,edit}:{status:ForestStatus; change:(status:ForestStatus)=>void; edit:()=>void}) {
  const api = useApi(), {t,locale} = useI18n(), agent = status.agent!
  const [report,setReport] = useState<ForestReport>(), [leaving,setLeaving] = useState(false)
  const {busy,error,run} = useAction()
  return <div className="space-y-3">
    <p>{t('Solum is an agent of this forest, under the name {name}.',{name:agent.name})} <span className="muted font-mono break-all">{agent.dir}</span></p>
    <p className="muted">{t(agent.main?'It reads the whole forest.':'It reads what everybody may see there, and its own pages.')} {t(COMING[agent.conversations])}</p>
    {!!status.waiting && <p>{t('Chat messages with their answers that wait to be brought in: {count}',{count:status.waiting})}</p>}
    {status.problem && <p className="warning rounded-lg p-3">{t('The last time failed:')} {errorText(status.problem.error,status.problem.text,locale)}</p>}
    <div className="actions">
      {!!status.waiting && <button className="btn" disabled={!!busy} onClick={()=>void run('bring',async()=>{ try { await api.bringToForest() } finally { change(await api.forest()) } })}>{t('Bring them in now')}</button>}
      <button className="btn" disabled={!!busy} onClick={()=>void run('check',async()=>setReport((await api.checkForest(false)).report))}>{t(busy==='check'?'Checking…':'Check everything')}</button>
      <button className="btn" disabled={!!busy} onClick={edit}>{t('Change my answers')}</button>
      <button className="btn" disabled={!!busy} onClick={()=>setLeaving(true)}>{t('Bring in nothing more')}</button>
    </div>
    <Keeper status={status} change={change}/>
    {leaving && <div role="group" aria-label={t('Bring in nothing more')} className="space-y-2"><p>{t('Solum is no agent there any more, and reads only what everybody may see. What came in stays in the forest.')}</p>
      <div className="actions"><button className="btn" disabled={!!busy} onClick={()=>setLeaving(false)}>{t('Cancel')}</button>
        <button className="btn danger" disabled={!!busy} onClick={()=>void run('leave',async()=>change(await api.leaveForest()))}>{t('Stop')}</button></div></div>}
    {report && <div role="status" className="space-y-2">
      <ul className="divide-y">{report.checks.map(({name,state,evidence})=><li key={name} className="py-2 space-y-1"><div className="flex items-center gap-2">{CHECKS[name]?t(CHECKS[name]):name}<span className="ml-auto"><StatusPill tone={STATES[state]?.[1]}>{STATES[state]?t(STATES[state][0]):state}</StatusPill></span></div>
        <p className="muted break-words">{evidence}</p></li>)}</ul>
      {agent.conversations!=='none' && (report.phrase ? <><p>{t('Write this in a chat, wait for the answer, and check again. That proves that chats come in.')}</p><CopyText words text={report.phrase}/></>
        : <button className="btn" disabled={!!busy} onClick={()=>void run('phrase',async()=>setReport((await api.checkForest(true)).report))}>{t('Prove that chats come in')}</button>)}
    </div>}
    {error && <p role="alert">{error}</p>}
  </div>
}

function Forest({refresh,current}:{current?:Status;refresh:()=>Promise<void>|void}) {
  const api = useApi(), {t} = useI18n()
  const [status,setStatus] = useState<ForestStatus>(), [error,setError] = useState(''), [editing,setEditing] = useState(false)
  const {busy:looking,error:lookError,run:look} = useAction(), windows = /^Win/.test(navigator.platform)
  useEffect(()=>{
    let here = true
    api.forest().then(status=>{ if (here) setStatus(status) },failure=>{ if (here) setError(errorMessage(failure)) })
    return ()=>{ here = false }
  },[api])
  const change = (status:ForestStatus) => { setStatus(status); setEditing(false); void refresh() }
  if (!status) return error ? <p role="alert">{error}</p> : <p className="muted">{t('Loading…')}</p>
  return <div className="space-y-4">
    <p className="muted">{t('A Memory Forest is a folder of plain pages that all your agents share. Its own program, forest, decides where each thing belongs, and Solum changes nothing there that you have not allowed.')}</p>
    {status.unfinished && <p className="warning rounded-lg p-3">{t('A pass was cut off while its pages were put into the forest, and they could not go back yet: {folder}. Solum tries that again when it starts and before the next pass.',{folder:status.unfinished})}</p>}
    {status.kept && <p className="warning rounded-lg p-3 break-words">{t('Somebody else has changed pages while Solum put a pass into the forest or took it back. What is in no page of it any more is in this folder: {folder}. Look through it, take what you need, and delete it when you are done.',{folder:status.kept})}</p>}
    {!status.version ? <><p>{t(windows?'Solum does not find the forest program. Install it in a terminal, then start Solum again.':'Solum does not find the forest program. Install it in a terminal with this, then look again.')}</p><CopyText text={windows?ON_WINDOWS:INSTALL}/>
        <p className="muted">{t('It needs Python 3.11 or newer. The one that Apple gives with its developer tools is older. python.org has a newer one.')}</p>
        {!windows&&<button type="button" className="btn" disabled={!!looking} onClick={()=>void look('look',async()=>change(await api.forest()))}>{t(looking?'Looking…':'Look again')}</button>}
        {lookError && <p role="alert">{lookError}</p>}</>
      : status.agent && !editing ? <Agent key={status.agent.dir} status={status} change={change} edit={()=>setEditing(true)}/>
      : <Setup current={current} from={status.agent} done={change} cancel={editing?()=>setEditing(false):undefined}/>}
  </div>
}

/** Asks solumd only when it is opened. */
export function ForestPanel({refresh,current}:{current?:Status;refresh:()=>Promise<void>|void}) {
  const {t} = useI18n(), [open,setOpen] = useState(false)
  return <Disclosure title={t('Agent Memory Forest')} onOpen={setOpen}>{open && <Forest refresh={refresh} current={current}/>}</Disclosure>
}
